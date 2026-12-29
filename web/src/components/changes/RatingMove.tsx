import type { PolicyChange } from "@/lib/api"
import { TIER_WORD } from "@/components/home/data"

// "Extensive 46 → Severe 0", when the new wording moved the site's rating.
export default function RatingMove({ rating }: { rating: NonNullable<PolicyChange["rating"]> }) {
  const { was, now } = rating
  return (
    <p className="move">
      <span className="was">
        {TIER_WORD[was.tier]} {was.score}
      </span>
      <span aria-hidden="true"> → </span>
      <span className="sr-only"> to </span>
      <b className={`t-${now.tier}`}>
        {TIER_WORD[now.tier]} {now.score}
      </b>
    </p>
  )
}
