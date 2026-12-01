/**
 * 页尾折叠块：文档里列出的视觉能力局限。
 * 全部来自 docs/api-notes.md §7（images-vision limitations）与 §3（输入限制）。
 */

import { EyeIcon } from "./icons";

const LIMITS: Array<{ title: string; detail: string }> = [
  {
    title: "医学图像",
    detail: "不适用于解读 X 光、CT、病理切片等医学影像，不能用它做诊断或健康建议。",
  },
  {
    title: "非拉丁文字",
    detail: "中文、日文、阿拉伯文等非拉丁文字的识别稳定性不如英文，可能漏字或误读。",
  },
  {
    title: "小字与密集排版",
    detail: "字号很小、行距很密或背景复杂时，文字容易被漏读、读错或臆造。",
  },
  {
    title: "旋转图像",
    detail: "倾斜、旋转的图片需要模型先「扶正」，旋转角度大时内容判断会出错。",
  },
  {
    title: "图表",
    detail: "对多轴、密集图例、堆叠面积图等的数值读取不可靠，不要把它当数据源。",
  },
  {
    title: "空间推理",
    detail: "精细的相对位置、遮挡关系、路径走向等空间推理容易出错。",
  },
  {
    title: "全景 / 鱼眼",
    detail: "超广角、全景、鱼眼等畸变图像会明显失真，距离与比例判断不可信。",
  },
  {
    title: "计数只是近似",
    detail: "「图里有几个人 / 几个按钮」这类计数是估计值，不要用于精确核对。",
  },
  {
    title: "元数据被忽略",
    detail: "文件名、EXIF、拍摄参数、GPS 等元数据不会被处理，只看像素内容。",
  },
  {
    title: "验证码会被拦截",
    detail: "出于安全策略，系统会阻止提交验证码（CAPTCHA）类图片。",
  },
  {
    title: "格式与上限",
    detail: "支持 PNG / JPEG / WEBP / 非动画 GIF；单张超过 30,000 图像块会被直接拒绝，而不是自动缩小。",
  },
];

export default function Limitations() {
  return (
    <section className="panel" style={{ marginTop: 20 }}>
      <details>
        <summary className="panel-head" style={{ cursor: "pointer", listStyle: "none" }}>
          <span className="panel-title">
            <EyeIcon />
            视觉能力的已知局限
          </span>
          <span className="tiny muted">来自官方文档 · 点击展开</span>
        </summary>
        <div className="panel-body" style={{ paddingTop: 0 }}>
          <p className="hint" style={{ marginTop: 0 }}>
            以下场景结果不可靠。涉及安全、医疗、财务或精确数值时，请人工复核。
          </p>
          <div className="grid-2" style={{ marginTop: 14 }}>
            {LIMITS.map((item) => (
              <div key={item.title}>
                <div className="label">{item.title}</div>
                <p className="hint">{item.detail}</p>
              </div>
            ))}
          </div>
        </div>
      </details>
    </section>
  );
}
