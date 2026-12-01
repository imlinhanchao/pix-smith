/**
 * 表情包预设 —— 纯数据，客户端与服务端共用（不要在这里 import node 模块）。
 */

export interface StickerStylePreset {
  id: string;
  label: string;
  prompt: string;
}

export interface StickerExpressionPreset {
  id: string;
  label: string;
  prompt: string;
}

export const STICKER_STYLES: StickerStylePreset[] = [
  { id: "flat", label: "扁平插画", prompt: "扁平矢量插画风格，粗描边，纯色填充，边缘干净利落，颜色明快" },
  { id: "3d", label: "3D 卡通", prompt: "3D 卡通渲染，圆润的塑料/黏土质感，柔和影棚光，轻微高光" },
  { id: "line", label: "手绘线条", prompt: "手绘线条风格，粗细不一的黑色描边，少量马克笔上色，纸张质感" },
  { id: "pixel", label: "像素风", prompt: "16-bit 像素画风格，硬边像素，有限调色板，无抗锯齿" },
  { id: "watercolor", label: "水彩", prompt: "水彩手绘风格，柔和晕染，边缘自然不规则，水彩纸纹理" },
  { id: "plush", label: "毛绒玩偶", prompt: "毛绒玩偶质感，蓬松的边缘，可见缝线，柔软织物" },
  { id: "sticker", label: "白边贴纸", prompt: "贴纸风格：角色外圈有均匀的白色描边，轻微投影，边缘干净" },
];

export const STICKER_EXPRESSIONS: StickerExpressionPreset[] = [
  { id: "happy", label: "开心", prompt: "开心地大笑，眼睛弯成月牙" },
  { id: "laugh", label: "大笑", prompt: "笑到合不拢嘴，眼睛眯成缝，身体后仰" },
  { id: "angry", label: "生气", prompt: "生气地鼓起脸颊，眉头紧皱，头顶冒气" },
  { id: "cry", label: "哭泣", prompt: "委屈地大哭，眼泪汪汪，嘴巴下撇" },
  { id: "speechless", label: "无语", prompt: "无语地翻白眼，旁边三条省略号形状的动作线（不要文字）" },
  { id: "shock", label: "震惊", prompt: "震惊地张大嘴巴，眼睛圆睁，身体微微后仰" },
  { id: "heart", label: "比心", prompt: "双手比出心形，脸上带甜甜的笑" },
  { id: "like", label: "点赞", prompt: "竖起大拇指点赞，自信微笑" },
  { id: "sleep", label: "睡觉", prompt: "闭眼睡着，头边飘着 Z 形符号" },
  { id: "eat", label: "干饭", prompt: "捧着饭碗大口吃饭，脸颊鼓鼓" },
  { id: "question", label: "疑问", prompt: "歪着头一脸疑惑，头顶一个问号形状的符号" },
  { id: "cheer", label: "加油", prompt: "握拳打气，充满干劲，眼神坚定" },
  { id: "wave", label: "打招呼", prompt: "抬手挥爪打招呼，友好微笑" },
  { id: "love", label: "喜欢", prompt: "双手捧脸，星星眼，周围几颗小爱心（不要文字）" },
];

export const STICKER_SIZES = [
  { label: "大（1024×1024）", value: "1024x1024" },
  { label: "中（896×896）", value: "896x896" },
] as const;

export const DEFAULT_EXPRESSIONS = ["happy", "laugh", "angry", "cry", "speechless", "heart"];

export function styleById(id: string): StickerStylePreset {
  return STICKER_STYLES.find((s) => s.id === id) ?? STICKER_STYLES[0];
}

export interface CustomReaction {
  label: string;
  prompt: string;
}

/** 批量自定义：每行一个「标签」或「标签|动作说明」，也接受中英文逗号分隔 */
export function parseBatchExpressions(text: string, max = 12): CustomReaction[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, max)
    .map((line) => {
      const [head, ...rest] = line.split(/[|｜]/);
      let label = head.trim();
      let prompt = rest.join("|").trim();
      if (!prompt && /[,，]/.test(label)) {
        const parts = label.split(/[,，]/);
        label = (parts.shift() ?? "").trim();
        prompt = parts.join("，").trim();
      }
      label = label.slice(0, 20);
      prompt = prompt.slice(0, 200);
      return { label, prompt: prompt || `做「${label}」这个表情或动作` };
    })
    .filter((r) => r.label.length > 0);
}

export function expressionById(input: string | { label: string; prompt?: string }): StickerExpressionPreset {
  if (typeof input !== "string") {
    const label = input.label.trim().slice(0, 20);
    return {
      id: `custom_${label}`,
      label,
      prompt: (input.prompt ?? "").trim().slice(0, 200) || `做「${label}」这个表情或动作`,
    };
  }
  const idOrLabel = input;
  return (
    STICKER_EXPRESSIONS.find((e) => e.id === idOrLabel || e.label === idOrLabel) ?? {
      id: idOrLabel,
      label: idOrLabel,
      prompt: `做「${idOrLabel}」这个表情或动作`,
    }
  );
}

/** MemeSticker 技能（2 张 3×2 贴纸表）固定的 12 个反应 */
export const MEME_STICKER_REACTIONS: Array<{ sheet: "a" | "b"; label: string; hint: string }> = [
  { sheet: "a", label: "开心", hint: "开心地笑" },
  { sheet: "a", label: "大笑", hint: "笑到合不拢嘴" },
  { sheet: "a", label: "生气", hint: "生气鼓脸颊" },
  { sheet: "a", label: "哭泣", hint: "委屈大哭" },
  { sheet: "a", label: "无语", hint: "无语翻白眼" },
  { sheet: "a", label: "震惊", hint: "震惊张嘴" },
  { sheet: "b", label: "比心", hint: "双手比心" },
  { sheet: "b", label: "点赞", hint: "竖大拇指" },
  { sheet: "b", label: "睡觉", hint: "闭眼睡觉" },
  { sheet: "b", label: "干饭", hint: "捧着碗吃饭" },
  { sheet: "b", label: "疑问", hint: "歪头疑惑" },
  { sheet: "b", label: "加油", hint: "握拳打气" },
];

/** key 背景色（用于贴纸表抠图） */
export const MEME_KEY_COLORS = [
  { id: "magenta", label: "洋红", hex: "#FF00FF" },
  { id: "cyan", label: "青色", hex: "#00FFFF" },
  { id: "green", label: "亮绿", hex: "#00FF00" },
  { id: "blue", label: "亮蓝", hex: "#0044FF" },
];

/** 批量自定义风格：每行一个风格描述 */
export function parseBatchStyles(text: string, max = 20): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const v = line.trim().slice(0, 160);
    if (!v || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
    if (out.length >= max) break;
  }
  return out;
}

/** 自定义项在 UI 里的稳定 key（用于本地库与选择状态） */
export function customExpressionKey(label: string, prompt: string): string {
  return `c:${label}:${prompt}`.slice(0, 240);
}
