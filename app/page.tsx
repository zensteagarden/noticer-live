// "/": the front door for visitors; a signed-in agency sees its own ledger instead.
import { FrontDoor } from "@/components/front/FrontDoor";
import { SIGNED_IN_HINT, SignedInLedger } from "@/components/front/SignedIn";

export default function Home() {
  return (
    <>
      <script dangerouslySetInnerHTML={{ __html: SIGNED_IN_HINT }} />
      <FrontDoor />
      <SignedInLedger />
    </>
  );
}
