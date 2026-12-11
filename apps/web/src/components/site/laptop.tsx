import Image from 'next/image';

/**
 * A real application screenshot inside a drawn silver laptop. The screen keeps the screenshot's
 * aspect ratio so nothing is warped, and the box has a fixed ratio so nothing shifts on load.
 */
export function Laptop({
  src,
  width,
  height,
  alt,
  priority = false,
}: {
  src: string;
  width: number;
  height: number;
  alt: string;
  priority?: boolean;
}) {
  return (
    <div className="relative mx-auto w-full max-w-[680px] drop-shadow-[0_30px_40px_rgba(0,0,0,0.45)]">
      {/* Lid */}
      <div className="rounded-t-[18px] bg-gradient-to-b from-[#d9dce1] via-[#c3c7ce] to-[#aeb3bb] p-[1.6%] pb-[2.2%] shadow-[inset_0_1px_0_rgba(255,255,255,0.7)]">
        <div className="rounded-[10px] bg-[#0b0d10] p-[1.8%]">
          <div
            className="relative overflow-hidden rounded-[4px] bg-white"
            style={{ aspectRatio: `${width} / ${height}` }}
          >
            <Image
              src={src}
              alt={alt}
              fill
              priority={priority}
              sizes="(min-width: 1024px) 680px, 92vw"
              className="object-cover object-top"
            />
            {/* Soft screen reflection */}
            <div
              className="pointer-events-none absolute inset-0 bg-gradient-to-br from-white/10 via-transparent to-transparent"
              aria-hidden
            />
          </div>
        </div>
      </div>
      {/* Base */}
      <div className="relative -mx-[6%] h-[18px] rounded-b-[14px] bg-gradient-to-b from-[#e3e6ea] via-[#c8ccd2] to-[#8e939b] shadow-[0_2px_0_#6f747b]">
        <div
          className="absolute top-0 left-1/2 h-[7px] w-[16%] -translate-x-1/2 rounded-b-lg bg-[#a9aeb6]"
          aria-hidden
        />
      </div>
    </div>
  );
}
