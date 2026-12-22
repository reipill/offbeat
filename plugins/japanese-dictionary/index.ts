import type { PluginEntry } from "../../src/pluginApi";

/** The reading happens in a worker, started when the first name with kanji shows up. */
const entry: PluginEntry<"japanese-dictionary"> = ({ file }) => {
  let worker: Promise<Worker> | null = null;
  const jobs = new Map<number, { done: (out: string[]) => void; fail: (e: Error) => void }>();
  let last = 0;
  let over = false;

  const launch = async () => {
    const url = URL.createObjectURL(new Blob([await file("worker.js")], { type: "text/javascript" }));
    const w = new Worker(url);
    w.onmessage = async (e: MessageEvent<{ need?: string; id?: number; out?: string[]; error?: string }>) => {
      const { need, id, out, error } = e.data;
      if (need) {
        const buf = await file(need).catch(() => new ArrayBuffer(0));
        return w.postMessage({ file: need, buf }, [buf]);
      }
      const job = jobs.get(id!);
      jobs.delete(id!);
      if (out) job?.done(out);
      else job?.fail(new Error(error ?? "unknown"));
    };
    if (over) w.terminate();
    return w;
  };
  return {
    read: async (texts) => {
      const w = await (worker ??= launch());
      const id = ++last;
      return new Promise((done, fail) => {
        jobs.set(id, { done, fail });
        w.postMessage({ id, texts });
      });
    },
    start: () => () => {
      over = true;
      worker?.then((w) => w.terminate());
    },
  };
};
export default entry;
