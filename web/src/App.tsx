import { ReconScrollHero } from "@/components/ui/recon-scroll-hero";
import { LiveConsole } from "@/components/live-console";
import { ReviewQueue } from "@/components/review-queue";
import { TopBar } from "@/components/top-bar";

export default function App() {
  return (
    <>
      <TopBar />
      <main>
        <ReconScrollHero />
        <LiveConsole />
        <ReviewQueue />
      </main>
    </>
  );
}
