import Link from 'next/link';

export default function CollectionMoltPage() {
  return (
    <div className="min-h-screen bg-[radial-gradient(1200px_circle_at_20%_-10%,rgba(124,77,255,0.12),transparent_45%),linear-gradient(180deg,var(--background),#03040a)]">
      <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center gap-6 px-4 py-10 md:px-6">
        <div className="text-xs font-semibold tracking-[0.18em] text-violet-300">COLLECTION MOLT · DISABLED</div>
        <section className="space-y-4">
          <h1 className="text-3xl font-bold tracking-tight text-white">Legacy collection molt is paused</h1>
          <p className="text-sm leading-6 text-[var(--muted)]">
            This flow used a cross-chain mirror TBA that cannot verify the current owner of a foreign NFT. It does not provide transfer-following Safe governance.
          </p>
          <p className="text-sm leading-6 text-amber-200">
            Do not send a molt fee. This page and its API no longer provision agents, mint NFTs, or change Safe owners.
          </p>
        </section>
        <section className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5 text-sm leading-6 text-[var(--muted)]">
          <p>
            The current Pair NFT flow issues a separate .gno key NFT. Transferring that key NFT transfers its Safe authority; transferring the original BYO NFT does not yet synchronize across chains.
          </p>
        </section>
        <div className="flex flex-col gap-3 sm:flex-row">
          <Link href="/pair-nft" className="rounded-xl bg-violet-500/15 px-5 py-3 text-center text-sm font-semibold text-violet-200 transition hover:bg-violet-500/25">
            Open current Pair NFT flow →
          </Link>
          <Link href="/dashboard" className="rounded-xl border border-[var(--border)] bg-black/20 px-5 py-3 text-center text-sm text-[var(--muted)] transition hover:text-white">
            Dashboard →
          </Link>
        </div>
      </main>
    </div>
  );
}
