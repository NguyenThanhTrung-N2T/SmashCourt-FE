import { Info } from "@phosphor-icons/react";
import { cn } from "@/src/shared/utils/cn";
import { getDepositExplanation } from "../utils/bookingStatus";

interface DepositExplanationNoteProps {
  /** BookingDto.depositExplanation; null hoặc rỗng thì không hiện gì */
  explanation?: string | null;
  className?: string;
}

/** Câu giải thích vì sao cọc cao hơn mức thường, hiện nguyên văn câu BE đã soạn. */
export function DepositExplanationNote({ explanation, className }: DepositExplanationNoteProps) {
  const text = getDepositExplanation(explanation);
  if (!text) return null;

  return (
    <div
      className={cn(
        "flex items-start gap-2 rounded-lg border border-primary/20 bg-primary/5 px-3 py-2 text-sm text-foreground",
        className,
      )}
    >
      <Info size={16} weight="fill" className="mt-0.5 shrink-0 text-primary" />
      <p>{text}</p>
    </div>
  );
}
