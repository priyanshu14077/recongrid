import { StoneHouseScrollHero } from "@/components/ui/stone-house-scroll-hero";
import { ReconScrollHero } from "@/components/ui/recon-scroll-hero";
import { LiveConsole } from "@/components/live-console";
import { ReviewQueue } from "@/components/review-queue";
import { TopBar } from "@/components/top-bar";

/* The opening film carries recongrid's copy; the fixed navbar sits over it
   and turns solid once the film has gone. */
export default function App() {
  return (
    <>
      <TopBar />
      <main id="top">
        <StoneHouseScrollHero />
        <ReconScrollHero />
        <LiveConsole />
        <ReviewQueue />
      </main>
    </>
  );
}
