// 知识库 markdown 渲染：react-native-marked + 自定义链接和图片。
// lifekb: → 应用内跳转；lifeasset: → 带 Bearer 加载 /api/kb/asset；外链用系统浏览器打开。
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Image, Linking, Text, View, useColorScheme, type ImageStyle, type TextStyle } from "react-native";
import { Renderer, useMarkdown, type RendererInterface } from "react-native-marked";
import { parseHref } from "../lib/kb.ts";
import { usePalette } from "./theme.ts";

/** 带请求头加载的图片，按原图比例铺满宽度 */
export function AuthImage({ uri, headers, alt }: { uri: string; headers?: Record<string, string>; alt?: string }) {
  const p = usePalette();
  const [ratio, setRatio] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const headerKey = JSON.stringify(headers ?? {});
  useEffect(() => {
    let alive = true;
    const ok = (w: number, h: number) => alive && w > 0 && h > 0 && setRatio(w / h);
    const fail = () => alive && setFailed(true);
    if (headers) Image.getSizeWithHeaders(uri, headers, ok, fail);
    else Image.getSize(uri, ok, fail);
    return () => {
      alive = false;
    };
    // headerKey 代表 headers 内容
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uri, headerKey]);
  if (failed) return <Text style={{ color: p.muted, fontSize: 13 }}>［图片加载失败{alt ? `：${alt}` : ""}］</Text>;
  return (
    <Image
      source={{ uri, headers }}
      accessible
      accessibilityLabel={alt || "图片"}
      resizeMode="contain"
      onError={() => setFailed(true)}
      style={{ width: "100%", aspectRatio: ratio ?? 4 / 3, borderRadius: 8, backgroundColor: p.border }}
    />
  );
}

class KbRenderer extends Renderer implements RendererInterface {
  constructor(
    private readonly onKbLink: (path: string, heading: string | null) => void,
    private readonly assetUrl: (path: string) => string,
    private readonly authHeader: Record<string, string>,
    private readonly linkColor: string,
  ) {
    super({ selectable: true });
  }

  override link(children: string | ReactNode[], href: string, styles?: TextStyle): ReactNode {
    const h = parseHref(href);
    const onPress = () => {
      if (h.kind === "kb") this.onKbLink(h.path, h.heading);
      else if (h.kind === "asset") void Linking.openURL(this.assetUrl(h.path)).catch(() => undefined);
      else if (/^(https?|mailto|tel):/i.test(h.url)) void Linking.openURL(h.url).catch(() => undefined);
    };
    return (
      <Text
        key={this.getKey()}
        accessibilityRole="link"
        onPress={onPress}
        style={[styles, { color: this.linkColor, textDecorationLine: "underline" }]}
      >
        {children}
      </Text>
    );
  }

  override image(uri: string, alt?: string, _style?: ImageStyle): ReactNode {
    const h = parseHref(uri);
    const key = this.getKey();
    if (h.kind === "asset") {
      // 只给我们自己的服务器带 token
      return <AuthImage key={key} uri={this.assetUrl(h.path)} headers={this.authHeader} alt={alt} />;
    }
    // 外站图片不自动加载（防提示注入用图片 URL 把数据带出去），显示成链接，点了才用浏览器打开
    if (h.kind === "external" && /^https?:/i.test(h.url)) {
      const url = h.url;
      return (
        <Text key={key} style={{ color: this.linkColor, textDecorationLine: "underline" }} onPress={() => void Linking.openURL(url).catch(() => undefined)}>
          ［外站图片：{alt || url}，点开查看］
        </Text>
      );
    }
    return (
      <Text key={key} style={{ color: this.linkColor }}>
        ［图片：{alt || uri}］
      </Text>
    );
  }
}

export function KbMarkdown({
  markdown,
  onKbLink,
  assetUrl,
  authHeader,
}: {
  markdown: string;
  onKbLink: (path: string, heading: string | null) => void;
  assetUrl: (path: string) => string;
  authHeader: Record<string, string>;
}) {
  const scheme = useColorScheme();
  const p = usePalette();
  const renderer = useMemo(
    () => new KbRenderer(onKbLink, assetUrl, authHeader, p.primary),
    // 每篇文件一个 renderer（里面有 slugger 状态）
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [markdown, p.primary],
  );
  const elements = useMarkdown(markdown, {
    colorScheme: scheme ?? undefined,
    renderer,
    theme: {
      colors: { text: p.text, link: p.primary, border: p.border, code: p.inputBg },
    },
  });
  return <View style={{ gap: 4 }}>{elements.map((el, i) => <View key={i}>{el}</View>)}</View>;
}
