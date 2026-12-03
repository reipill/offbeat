// Shows a recap in the design it was made with. Each design lives in components/recap/ and is
// never changed after release, so a recap always looks the way it did when it came out.
import { RECAP_DESIGN_FALLBACK } from "../recap";
import { useStore } from "../store";
import type { Recap } from "../types";
import { LeatherV1Stories } from "./recap/LeatherV1";

const DESIGNS: Record<string, (p: { recap: Recap }) => React.ReactNode> = {
  "leather-1": LeatherV1Stories,
};

export function RecapStories() {
  const recap = useStore((s) => s.recapOpen);
  if (!recap) return null;
  const Design = DESIGNS[recap.design ?? RECAP_DESIGN_FALLBACK] ?? DESIGNS[RECAP_DESIGN_FALLBACK];
  return <Design key={recap.id} recap={recap} />;
}
