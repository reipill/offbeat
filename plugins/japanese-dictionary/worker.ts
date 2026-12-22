// Japanese readings for song names with kanji, so typing romaji finds them ("zankyousanka" finds
// 残響散歌). Uses a Japanese dictionary (kuromoji), whose files the page hands over when asked.
import { TokenizerBuilder } from "@patdx/kuromoji";
import { toRomaji } from "wanakana";

type Tokenizer = Awaited<ReturnType<TokenizerBuilder["build"]>>;
let tokenizer: Promise<Tokenizer> | null = null;
const page = self as unknown as Worker;
const waiting = new Map<string, (buf: ArrayBuffer) => void>();

async function gunzip(buf: ArrayBuffer): Promise<ArrayBuffer> {
  const bytes = new Uint8Array(buf);
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return buf;
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

function load(): Promise<Tokenizer> {
  tokenizer ??= new TokenizerBuilder({
    loader: {
      async loadArrayBuffer(url: string) {
        const name = url.split("/").pop()!;
        const buf = await new Promise<ArrayBuffer>((got) => {
          waiting.set(name, got);
          page.postMessage({ need: name });
        });
        if (!buf.byteLength) throw new Error(`The Japanese dictionary is missing ${name}`);
        return gunzip(buf);
      },
    },
  }).build();
  return tokenizer;
}

self.onmessage = async (e: MessageEvent<{ id: number; texts: string[]; file?: string; buf?: ArrayBuffer }>) => {
  const { id, texts, file, buf } = e.data;
  if (file) {
    waiting.get(file)?.(buf!);
    return void waiting.delete(file);
  }
  try {
    const t = await load();
    const out = texts.map((text) =>
      t
        .tokenize(text)
        .map((tok) => (tok.reading && tok.reading !== "*" ? toRomaji(tok.reading) : tok.surface_form))
        .join(" "),
    );
    page.postMessage({ id, out });
  } catch (err) {
    page.postMessage({ id, error: String(err) });
  }
};
