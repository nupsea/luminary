import { cn } from "@/lib/utils"

interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  children: React.ReactNode
}

export function Card({ className, children, ...props }: CardProps) {
  return (
    <div className={cn("rounded-lg border border-hairline bg-raised p-4", className)} {...props}>
      {children}
    </div>
  )
}
