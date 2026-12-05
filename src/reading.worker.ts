// Japanese readings for song names with kanji, so typing romaji finds them ("zankyousanka" finds
// 残響散歌). Uses a Japanese dictionary (kuromoji), loaded only when the library has kanji.
import { TokenizerBuilder } from "@patdx/kuromoji";
import { toRomaji } from "wanakana";

type Tokenizer = Awaited<ReturnType<TokenizerBuilder["build"]>>;
let tokenizer: Promise<Tokenizer> | null = null;

async function gunzip(buf: ArrayBuffer): Promise<ArrayBuffer> {
  const bytes = new Uint8Array(buf);
  // Already unpacked (some servers decompress on the way): use as-is.
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return buf;
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

function load(): Promise<Tokenizer> {
  tokenizer ??= new TokenizerBuilder({
    loader: {
      async loadArrayBuffer(url: string) {
        // Shipped as "<name>.dat.gz.bin" so nothing along the way unpacks it on its own.
        const name = url.split("/").pop()!;
        const res = await fetch(`/jdict/${name}.bin`);
        if (!res.ok) throw new Error(`Couldn't load the Japanese dictionary (${name}: ${res.status})`);
        return gunzip(await res.arrayBuffer());
      },
    },
  }).build();
  return tokenizer;
}

self.onmessage = async (e: MessageEvent<{ id: number; texts: string[] }>) => {
  const { id, texts } = e.data;
  try {
    const t = await load();
    const out = texts.map((text) =>
      t
        .tokenize(text)
        .map((tok) => (tok.reading && tok.reading !== "*" ? toRomaji(tok.reading) : tok.surface_form))
        .join(" "),
    );
    (self as unknown as Worker).postMessage({ id, out });
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, error: String(err) });
  }
};
