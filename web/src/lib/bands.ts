import "server-only"
import { cacheLife } from "next/cache"
import { getRubric } from "./api"

// The score range of each rating (Severe 0 to 39, and so on), from the live
// rubric so the drawings can't drift from the scorer. Cached for an hour:
// the bands change only with a new scorer. Empty when the API can't be
// reached, and the drawings then leave the bands out.
export async function scoreBands(): Promise<Record<string, [number, number]>> {
  "use cache"
  cacheLife("hours")
  try {
    return (await getRubric()).scoring?.bands ?? {}
  } catch {
    return {}
  }
}
