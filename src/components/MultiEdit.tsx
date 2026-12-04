// Editing details of several songs at once: only the fields you change are applied.
import { useMemo, useState } from "react";
import { saveOverrides } from "../actions";
import { effectiveMeta } from "../meta";
import { get, set, toast } from "../store";
import type { Meta } from "../types";
import { Modal } from "./common";

type Key = "artists" | "album" | "albumArtist" | "year";
const FIELDS: { key: Key; label: string; hint?: string }[] = [
  { key: "artists", label: "Artists", hint: "Separate several with commas" },
  { key: "album", label: "Album" },
  { key: "albumArtist", label: "Album artist" },
  { key: "year", label: "Year" },
];

const show = (m: Meta, k: Key) => (k === "artists" ? m.artists.join(", ") : String(m[k] ?? ""));

export function MultiEditDialog({ trackIds }: { trackIds: string[] }) {
  const tracks = useMemo(() => trackIds.map((id) => get().library.tracks[id]).filter(Boolean), [trackIds]);
  const initial = useMemo(() => {
    const out = {} as Record<Key, { value: string; mixed: boolean }>;
    for (const f of FIELDS) {
      const values = new Set(tracks.map((t) => show(effectiveMeta(t), f.key)));
      out[f.key] = values.size === 1 ? { value: [...values][0], mixed: false } : { value: "", mixed: true };
    }
    return out;
  }, [tracks]);
  const [values, setValues] = useState<Record<Key, string>>(() => Object.fromEntries(FIELDS.map((f) => [f.key, initial[f.key].value])) as Record<Key, string>);
  const close = () => set({ dialog: null });
  const changed = FIELDS.filter((f) => values[f.key] !== initial[f.key].value);

  const save = async () => {
    const patch: Partial<Meta> = {};
    for (const f of changed) {
      const v = values[f.key].trim();
      if (f.key === "artists") patch.artists = v.split(",").map((a) => a.trim()).filter(Boolean);
      else patch[f.key] = v;
    }
    close();
    for (const t of tracks) await saveOverrides(t.id, { ...t.overrides, ...patch });
    toast(`Updated ${tracks.length} songs`);
  };

  return (
    <Modal
      title={`Edit ${tracks.length} songs`}
      onClose={close}
      width={480}
      footer={
        <>
          <button className="btn plain" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" disabled={!changed.length} onClick={save}>
            Save
          </button>
        </>
      }
    >
      <p className="settings-note">Only the fields you change are applied to every selected song. Titles stay as they are.</p>
      <div className="edit-fields">
        {FIELDS.map((f) => (
          <label key={f.key} className="field">
            <span>{f.label}</span>
            <input
              className="text-input"
              value={values[f.key]}
              placeholder={initial[f.key].mixed ? "Different for each song (leave to keep)" : ""}
              onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
            />
            {f.hint && <small className="field-hint">{f.hint}</small>}
          </label>
        ))}
      </div>
    </Modal>
  );
}
