export default function BrandMark({ size = 30 }: { size?: number }) {
  return (
    <div className="brand-mark" style={{ width: size, height: size, borderRadius: size / 3.4 }}>
      <svg width={size * 0.58} height={size * 0.58} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="12" cy="12" r="8.2" stroke="rgba(8,9,12,0.92)" strokeWidth="2.4" />
        <path d="M12 3.8v16.4" stroke="rgba(8,9,12,0.92)" strokeWidth="2.4" strokeLinecap="round" />
        <path d="M12 6.6a5.4 5.4 0 0 0 0 10.8Z" fill="rgba(8,9,12,0.92)" />
      </svg>
    </div>
  );
}
