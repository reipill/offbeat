// The user's profile picture, and the button with it at the top right of the app.
import { useEffect, useState } from "react";
import { Icon } from "../icons";
import { inkOn } from "../theme";
import type { Profile } from "../profileTypes";
import { goBack, navigate, useStore } from "../store";
import { CroppedImage } from "./common";

export function Avatar({ size, p }: { size: number; p: Pick<Profile, "avatar" | "avatarCrop" | "name" | "accent"> }) {
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [p.avatar]);
  if (p.avatar && !bad) 
    return (
      <span className="avatar-img" style={{ width: size, height: size }}>
        <CroppedImage url={p.avatar} crop={p.avatarCrop} onError={() => setBad(true)} />
      </span>
    );
  const ch = p.name.trim()[0];
  return (
    <span className="avatar-img blank" style={{ width: size, height: size, background: p.accent, color: inkOn(p.accent), fontSize: size * 0.46 }}>
      {ch ? ch.toUpperCase() : <Icon name="user" size={size * 0.6} />}
    </span>
  );
}

/** The picture at the top right of the app, on every page. */
export function AvatarButton() {
  const p = useStore((s) => s.profile);
  const on = useStore((s) => s.view.kind === "profile" && !s.recordOpen && !s.photoAlbumOpen);
  return (
    <button className={`avatar-btn ${on ? "on" : ""}`} onClick={() => (on ? goBack() : navigate({ kind: "profile" }))} title={p.name.trim() || "Your profile"} aria-label="Your profile">
      <Avatar size={32} p={p} />
    </button>
  );
}
