// What Noticer Check collects, keeps and shares. Written to match the code exactly.
export const metadata = { title: "Privacy and retention · Noticer Check" };

export default function CheckPrivacy() {
  return (
    <article>
      <h1 className="nck-claim" style={{ fontSize: "1.9rem" }}>Privacy and retention</h1>
      <p className="nck-p">Noticer Check is free and needs no account. This page says exactly what happens to what you send.</p>

      <section className="nck-sec">
        <h2 className="nck-h2">Your screenshot</h2>
        <ul className="nck-list">
          <li>Before upload, your browser shrinks the image and re-saves it, which removes location and camera details.</li>
          <li>On our server it is read once to find the claim, then dropped from memory. It is never saved to disk or to our database, and never shown to anyone else.</li>
          <li>To read it we send it to an AI model through Vercel AI Gateway. Vercel says it does not keep or train on this content; the model provider handles it under its own terms.</li>
          <li>We keep only a fingerprint (a SHA-256 hash), its size and its file type, to spot repeated abuse.</li>
        </ul>
      </section>

      <section className="nck-sec">
        <h2 className="nck-h2">What we keep</h2>
        <ul className="nck-list">
          <li>The text you typed, the claim we found (with email addresses, phone numbers and handles removed), the result, and the list of public sources we checked.</li>
          <li>A scrambled form of your network address, changed every day, used only for fair-use limits. It is erased after 48 hours.</li>
          <li>Daily totals (for example, how many checks finished). These contain no content and no identifiers.</li>
        </ul>
      </section>

      <section className="nck-sec">
        <h2 className="nck-h2">How long</h2>
        <ul className="nck-list">
          <li>Results you do not share: wiped after 30 days.</li>
          <li>Results you share: wiped after 365 days, or as soon as you stop sharing and delete them.</li>
          <li>You can delete your submission at any time from the result screen, on the device you used. Deleting stops any share link at once.</li>
        </ul>
      </section>

      <section className="nck-sec">
        <h2 className="nck-h2">Sharing</h2>
        <p className="nck-p">
          Results are private until you press Share result. A shared link shows the claim, the verdict, the explanation and the public sources. It never
          shows your screenshot, your typed text or anything about you.
        </p>
      </section>

      <section className="nck-sec">
        <h2 className="nck-h2">What we never do</h2>
        <ul className="nck-list">
          <li>No advertising, no selling of data, no tracking cookies.</li>
          <li>We do not use your submissions to train AI models, and we do not use them for anything except running and protecting this service.</li>
        </ul>
      </section>

      <section className="nck-sec">
        <h2 className="nck-h2">How results are reached</h2>
        <p className="nck-p">
          A screenshot shows what someone claims; it is never treated as proof. We look for independent public sources, and a verdict needs a quote that
          appears word for word in a source we fetched. Noticer’s private verification engine re-checks that evidence and seals the result. When the
          evidence is missing, mixed or cannot be confirmed, the answer is INCONCLUSIVE.
        </p>
      </section>
    </article>
  );
}
