// An answer's general-knowledge part, set apart from its sources (#443).

import { MarkdownRenderer } from "@/components/MarkdownRenderer"

export function GeneralKnowledgeBlock({ text, wholeAnswer }: { text: string; wholeAnswer: boolean }) {
  return (
    <aside
      aria-label="General knowledge, not from your documents"
      className="mt-3 rounded-md border border-hairline bg-sunken px-3 py-2"
    >
      <p className="text-caption font-medium text-caution-fg">
        {wholeAnswer
          ? "Your documents do not answer this. From general knowledge, with no source:"
          : "Not from your documents. From general knowledge, with no source:"}
      </p>
      <div className="[&_p]:text-body [&_p]:my-1 [&_ul]:my-1 [&_ul]:pl-5 [&_ul]:list-disc">
        <MarkdownRenderer>{text}</MarkdownRenderer>
      </div>
    </aside>
  )
}
