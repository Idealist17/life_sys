// 会话：服务器地址 + 机器 token（expo-secure-store）、API 客户端、离线队列，以及联网 / 回到前台时补发。
import AsyncStorage from "@react-native-async-storage/async-storage";
import { focusManager, onlineManager, useQueryClient } from "@tanstack/react-query";
import * as Network from "expo-network";
import * as SecureStore from "expo-secure-store";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState } from "react-native";
import { dayOf, type Me } from "@life/shared";
import { createApi, type Api, type ApiConfig } from "./lib/api.ts";
import { createQueue, type FlushResult, type OfflineQueue, type QueueItem } from "./lib/queue.ts";

const KEY_URL = "life.serverUrl";
const KEY_TOKEN = "life.token";
/** 上次 /api/me 的结果：离线时也能算「今天」 */
const KEY_ME = "life.me";

export const DEFAULT_SERVER_URL = "https://life.nebu1a.cloud";

/** 按服务器的时区和一天分界算「今天」；离线补发时日期也对。算不出来交给服务器（undefined） */
export function todayFor(me: Me | null, now = new Date()): string | undefined {
  if (!me) return undefined;
  try {
    return dayOf(now, { timeZone: me.timeZone, dayStartHour: me.dayStartHour });
  } catch {
    return undefined;
  }
}

const queue: OfflineQueue = createQueue(AsyncStorage);

interface Session {
  ready: boolean;
  config: ApiConfig | null;
  api: Api | null;
  me: Me | null;
  queue: OfflineQueue;
  queueItems: QueueItem[];
  /** token 被吊销（补发或请求时 401） */
  unauthorized: boolean;
  save(config: ApiConfig, me: Me): Promise<void>;
  signOut(): Promise<void>;
  flush(): Promise<FlushResult | null>;
  setMe(me: Me): void;
  markUnauthorized(): void;
}

const Ctx = createContext<Session | null>(null);

export function useSession(): Session {
  const s = useContext(Ctx);
  if (!s) throw new Error("useSession 必须在 SessionProvider 里");
  return s;
}

/** 已登录界面里用：api 一定存在 */
export function useApi(): Api {
  const { api } = useSession();
  if (!api) throw new Error("还没配置服务器");
  return api;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [ready, setReady] = useState(false);
  const [config, setConfig] = useState<ApiConfig | null>(null);
  const [me, setMeState] = useState<Me | null>(null);
  const [queueItems, setQueueItems] = useState<QueueItem[]>([]);
  const [unauthorized, setUnauthorized] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const [url, token, meRaw] = await Promise.all([
          SecureStore.getItemAsync(KEY_URL),
          SecureStore.getItemAsync(KEY_TOKEN),
          AsyncStorage.getItem(KEY_ME),
        ]);
        if (url && token) setConfig({ baseUrl: url, token });
        if (meRaw) setMeState(JSON.parse(meRaw) as Me);
      } catch {
        // 读不到当作未配置
      }
      setQueueItems(await queue.list());
      setReady(true);
    })();
    return queue.subscribe(setQueueItems);
  }, []);

  const api = useMemo(() => (config ? createApi(config) : null), [config]);
  const apiRef = useRef(api);
  apiRef.current = api;

  const flush = useCallback(async () => {
    const a = apiRef.current;
    if (!a) return null;
    const r = await queue.flush(a);
    if (r.unauthorized) setUnauthorized(true);
    if (r.sent > 0) void qc.invalidateQueries();
    return r;
  }, [qc]);

  // 联网、回到前台：补发队列，并让 react-query 知道
  useEffect(() => {
    const netSub = Network.addNetworkStateListener((s) => {
      const online = s.isConnected !== false && s.isInternetReachable !== false;
      onlineManager.setOnline(online);
      if (online) void flush();
    });
    const appSub = AppState.addEventListener("change", (st) => {
      focusManager.setFocused(st === "active");
      if (st === "active") void flush();
    });
    return () => {
      netSub.remove();
      appSub.remove();
    };
  }, [flush]);

  // 配置好之后先补发一次
  useEffect(() => {
    if (api) void flush();
  }, [api, flush]);

  const value: Session = {
    ready,
    config,
    api,
    me,
    queue,
    queueItems,
    unauthorized,
    async save(cfg, m) {
      await SecureStore.setItemAsync(KEY_URL, cfg.baseUrl);
      await SecureStore.setItemAsync(KEY_TOKEN, cfg.token);
      await AsyncStorage.setItem(KEY_ME, JSON.stringify(m));
      qc.clear();
      setUnauthorized(false);
      setMeState(m);
      setConfig(cfg);
    },
    async signOut() {
      await SecureStore.deleteItemAsync(KEY_TOKEN);
      qc.clear();
      setConfig(null);
    },
    flush,
    setMe(m) {
      setMeState(m);
      void AsyncStorage.setItem(KEY_ME, JSON.stringify(m));
    },
    markUnauthorized() {
      setUnauthorized(true);
    },
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
