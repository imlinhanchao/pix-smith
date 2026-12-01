/** 品牌标识：由 OpenAI 图像模型按项目名生成的图标（见 docs/brand/logo-1024.png） */
export default function BrandMark({ size = 30 }: { size?: number }) {
  return (
    <img
      src="/pixsmith-logo.png"
      alt="PixSmith"
      width={size}
      height={size}
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size / 3.4),
        display: "block",
        flex: "0 0 auto",
        boxShadow: "0 8px 20px -12px rgba(0,0,0,0.9)",
      }}
    />
  );
}
