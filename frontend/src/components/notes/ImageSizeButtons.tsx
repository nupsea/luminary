import { IconButton } from "@/components/ui/button"
import { parseImageAlt, type ImageSize } from "@/lib/noteDiagrams"
import { cn } from "@/lib/utils"

const IMAGE_SIZES: ImageSize[] = ["small", "medium", "large"]

/** S / M / L for the one image a block holds; an unsized image draws at medium. */
export function ImageSizeButtons({
  alt,
  className,
  onSetSize,
}: {
  alt: string
  className?: string
  onSetSize: (size: ImageSize) => void
}) {
  const current = parseImageAlt(alt).size ?? "medium"
  return IMAGE_SIZES.map((size) => (
    <IconButton
      key={size}
      label={`Image size: ${size}`}
      tooltip={false}
      title={`Image size: ${size}`}
      aria-pressed={size === current}
      onClick={() => onSetSize(size)}
      className={cn(className, "text-caption uppercase", size === current && "bg-hover text-ink-1")}
    >
      {size[0]}
    </IconButton>
  ))
}
