import { cn } from "@/lib/utils";

/**
 * MyronAI brand mark (agentmail-style @ / envelope with two dots). Rendered on a
 * light rounded tile so it reads consistently in both light and dark themes.
 * The paths are recentred from the 1080×1080 source into a 0..100 viewBox.
 */
export function Logo({ className }: { className?: string }) {
  return (
    <div className={cn("flex items-center justify-center rounded-md bg-white", className)}>
      <svg viewBox="0 0 100 100" className="size-[70%]" xmlns="http://www.w3.org/2000/svg" aria-hidden>
        <g transform="translate(0.7,0) scale(0.159) translate(-329,-212)">
          <g transform="matrix(-25.8244 0 0 26.1915 638.9668 526.7758)">
            <path
              fill="#0b0b0c"
              transform="translate(-12, -12)"
              d="M 4.87 20.5 C 6.89 20.79 8.95 20.94 11 20.98 L 11 23 C 11 23.55 11.45 24 12 24 C 12.55 24 13 23.55 13 23 L 13 20.98 C 15.06 20.94 17.14 20.78 19.18 20.5 C 21.47 20.18 23.32 18.34 23.68 16.04 C 23.89 14.71 24 13.35 24 12 C 24 10.65 23.89 9.28 23.68 7.94 C 23.31 5.61 21.49 3.83 19.13 3.5 C 18.47 3.4 17.81 3.33 17.15 3.26 C 17.44 2.52 18.1599 2 19 2 C 19.55 2 20 1.55 20 1 C 20 0.45 19.55 0 19 0 C 17.1 0 15.52 1.33 15.11 3.1 C 11.68 2.89 8.21 3.02 4.82 3.5 C 2.5 3.83 0.69 5.61 0.32 7.94 C 0.11 9.28 0 10.65 0 12 C 0 13.35 0.11 14.71 0.32 16.04 C 0.68 18.34 2.55 20.18 4.87 20.5 Z M 16 11 C 16.55 11 17 11.45 17 12 C 17 12.55 16.55 13 16 13 C 15.45 13 15 12.55 15 12 C 15 11.45 15.45 11 16 11 Z M 12 5 C 13 5 14 5.04 15 5.1 L 15 9.18 C 13.84 9.6 13 10.7 13 12 C 13 13.65 14.35 15 16 15 C 17.65 15 19 13.65 19 12 C 19 10.7 18.16 9.6 17 9.18 L 17 5.26 C 17.62 5.32 18.24 5.39 18.86 5.48 C 20.33 5.68 21.48 6.8 21.71 8.25 C 21.9 9.49 22 10.75 22 12 C 22 13.24 21.9 14.5 21.71 15.73 C 21.48 17.17 20.33 18.32 18.9 18.52 C 16.29 18.88 13.64 19.03 11 18.98 L 11 8.78 C 11 7.39 10.46 6.06 9.51 5.07 C 10.34 5.03 11.17 5 12 5 Z"
            />
          </g>
          <circle fill="#fff" transform="matrix(0.5275 0 0 0.5275 742.6107 453.0166)" cx="0" cy="0" r="75" />
          <circle fill="#fff" transform="matrix(0.5275 0 0 0.5275 867.5569 449.1067)" cx="0" cy="0" r="75" />
        </g>
      </svg>
    </div>
  );
}
