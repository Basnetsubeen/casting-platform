import { memo } from "react";
import { Tv, Blinds, Lightbulb } from "lucide-react";
import { t } from "./language";

type Props = {
  lights: { name: string; state: string | null }[];
  shade?: string | null;
  sheer?: string | null;
  tv?: boolean;
  open: (page: string) => void;
  busy: boolean;
  toggleLamp: (name: string, on: boolean) => void;
};

const draw = (x: number, y: number, z: number) => [360 + x - y, 182 + 0.44 * (x + y) - z].join(",");
const wall = (x: number, y: number, z: number, left = false) =>
  "matrix(1 " + (left ? "-.44" : ".44") + " 0 1 " + draw(x, y, z) + ")";
const floor = (x: number, y: number, z: number) => "matrix(1 .44 -1 .44 " + draw(x, y, z) + ")";

// A cabinet, slab or cushion projected onto the room's three axes.
function box(
  x: number,
  y: number,
  z: number,
  w: number,
  d: number,
  h: number,
  top: string,
  front: string,
  side: string,
  radius = 0,
) {
  return (
    <g>
      <rect width={w} height={h} rx={radius} transform={wall(x, y + d, z + h)} fill={front} />
      <rect width={d} height={h} rx={radius} transform={wall(x + w, y + d, z + h, true)} fill={side} />
      <rect width={w} height={d} rx={radius} transform={floor(x, y, z + h)} fill={top} />
    </g>
  );
}
const times = (n: number) => Array.from({ length: n }, (_, i) => i);

const Illustration = memo(function Illustration({
  lampL,
  lampR,
  cove,
  night,
  ceiling,
  closed,
  sheer,
  tv,
}: Record<"lampL" | "lampR" | "cove" | "night" | "ceiling" | "closed" | "sheer" | "tv", boolean>) {
  return (
    <svg viewBox="0 0 720 496" className="model" aria-hidden="true">
      <defs>
        <linearGradient id="wood" x2="1" y2=".75">
          <stop stopColor="#ad7663" />
          <stop offset=".6" stopColor="#714540" />
          <stop offset="1" stopColor="#452d34" />
        </linearGradient>
        <linearGradient id="wall" x2="0" y2="1">
          <stop stopColor={ceiling ? "#ffdcaf" : "#967067"} />
          <stop offset="1" stopColor="#423039" />
        </linearGradient>
        <linearGradient id="linen" x2=".9" y2="1">
          <stop stopColor="#ae8b84" />
          <stop offset=".33" stopColor="#fff1d7" />
          <stop offset="1" stopColor="#c29887" />
        </linearGradient>
        <linearGradient id="ocean" x2=".2" y2="1">
          <stop stopColor="#314773" />
          <stop offset=".45" stopColor="#c78292" />
          <stop offset=".62" stopColor="#ffbe83" />
          <stop offset="1" stopColor="#3c4763" />
        </linearGradient>
        <linearGradient id="glass" x2="1" y2="1">
          <stop stopColor="#273347" />
          <stop offset=".62" stopColor="#111324" />
          <stop offset="1" stopColor="#463347" />
        </linearGradient>
        <radialGradient id="bulb">
          <stop stopColor="#fff5b4" />
          <stop offset=".25" stopColor="#ffb566" stopOpacity=".72" />
          <stop offset="1" stopColor="#f97831" stopOpacity="0" />
        </radialGradient>
        <pattern id="drape" width="13" height="10" patternUnits="userSpaceOnUse">
          <path fill="#74525a" d="M0 0h13v10H0z" />
          <path fill="#ac7970" d="M1 0h5v10H1z" />
          <path fill="#503742" d="M10 0h3v10h-3z" />
        </pattern>
      </defs>
      {box(0, 0, -14, 320, 312, 14, "url(#wood)", "#462e32", "#322330")}
      <g transform={floor(0, 0, 0)} stroke="#321f28" opacity=".3">
        {times(15).map((i) => (
          <path key={i} d={"M0 " + i * 21 + "h320"} />
        ))}
      </g>
      {box(-8, 0, 0, 8, 312, 161, "#b28573", "#886359", "url(#wall)")}
      {box(0, -8, 0, 320, 8, 161, "#d2a188", "url(#wall)", "#825555")}
      <g transform={wall(0, 312, 160, true)}>
        <rect y="8" width="312" height="146" fill="url(#wood)" />
        {times(52).map((i) => (
          <rect key={i} x={i * 6} y="8" width="2" height="147" fill="#432431" opacity=".45" />
        ))}
        <rect y="6" width="312" height="3" fill={cove ? "#ffdd98" : "#432632"} />
        {cove && <ellipse cx="154" cy="15" rx="175" ry="25" fill="url(#bulb)" opacity=".44" />}
        <rect x="22" y="81" width="267" height="76" rx="5" fill="#482f36" />
        {times(13).map((i) => (
          <rect key={i} x={24 + i * 20.3} y="83" width="19.2" height="72" rx="3" fill="#90645b" />
        ))}
        {cove && <rect x="22" y="79" width="267" height="2" fill="#ffca85" />}
        <rect x="107" y="17" width="98" height="54" fill="#492632" stroke="#be8b65" strokeWidth="2" />
        <rect x="111" y="21" width="90" height="46" fill="#e2bc95" />
        <circle cx="164" cy="39" r="13" fill="#c56243" />
        <path d="M111 51q28-18 60 3l30-13v26h-90" fill="#975345" />
        <path d="M111 44q27 1 48 16l42-8v15h-90" fill="#303746" />
      </g>
      <g transform={wall(12, 0, 149)}>
        <rect width="162" height="143" fill="url(#ocean)" />
        <circle cx="60" cy="52" r="16" fill="#ffe0ab" />
        {times(18).map((i) => (
          <g key={i} transform={"translate(" + i * 9 + " " + (67 + ((i * 7) % 26)) + ")"}>
            <rect width="9" height="42" fill={i % 2 ? "#4b4865" : "#67526b"} />
            <path d="M2 4h2m1 4h2M3 16h1" stroke="#edb68b" />
          </g>
        ))}
        <rect y="101" width="162" height="42" fill="#38415d" />
        {times(13).map((i) => (
          <path
            key={i}
            d={"M" + ((i * 23) % 145) + " " + (103 + ((i * 8) % 38)) + "h12"}
            stroke="#b58791"
            opacity=".6"
          />
        ))}
        {[0, 54, 108, 158].map((x) => (
          <rect key={x} x={x} width="4" height="143" fill="#251f30" />
        ))}
        <rect width="162" y="93" height="4" fill="#302736" />
        {sheer && <rect width="162" height="143" fill="#ffe1c9" opacity=".5" />}
        <rect x="-6" y="-7" width={closed ? 88 : 17} height="155" fill="url(#drape)" />
        <rect x={closed ? 81 : 151} y="-7" width={closed ? 88 : 17} height="155" fill="url(#drape)" />
      </g>
      <g transform={wall(202, 0, 124)}>
        <rect width="102" height="61" rx="3" fill="#171a21" stroke="#28212c" strokeWidth="3" />
        <rect x="2" y="2" width="98" height="56" fill={tv ? "url(#ocean)" : "url(#glass)"} />
        {tv && (
          <>
            <circle cx="70" cy="30" r="11" fill="#fff3d2" />
            <path d="M2 45L28 24 65 47 100 33V58H2" fill="#3e4760" />
            <path d="M2 51L45 39 100 52V58H2" fill="#212e4b" />
          </>
        )}
      </g>
      {box(191, 0, 8, 122, 31, 28, "#bc8970", "#694242", "#442c36")}
      {box(202, 9, 36, 68, 6, 5, "#443144", "#261f2c", "#1e192a")}
      <g transform={floor(38, 52, 1)}>
        <rect width="235" height="230" rx="12" fill="#545268" stroke="#a59085" strokeWidth="4" />
        <rect x="8" y="8" width="219" height="214" rx="8" fill="none" stroke="#d8bb9c" strokeDasharray="3 4" />
        {times(9).map((i) => (
          <path key={i} d={"M12 " + (i * 23 + 23) + "h211"} stroke="#b1958c" opacity=".36" />
        ))}
      </g>
      {[35, 277].map((y, i) => {
        const on = i ? lampL : lampR;
        return (
          <g key={y}>
            {box(4, y - 20, 5, 35, 40, 26, "#bf9171", "#784c44", "#51343b")}
            {on && <circle cx={360 - y + 14} cy={108 + y * 0.44} r="62" fill="url(#bulb)" />}
            <g transform={"translate(" + (374 - y) + " " + (30 + y * 0.44) + ")"}>
              <path d="M0 0v66" stroke="#432e2b" strokeWidth="2" />
              <rect x="-4" y="60" width="8" height="10" fill="#cb9253" />
              <circle cy="77" r="11" fill={on ? "#fffbd4" : "#b99a88"} />
            </g>
          </g>
        );
      })}
      {night && <ellipse cx="383" cy="332" rx="163" ry="87" fill="url(#bulb)" />}
      {box(9, 69, 7, 197, 174, 23, "#8b6457", "#54373b", "#482c32")}
      {box(8, 69, 30, 198, 174, 20, "#fbe0be", "#d1ac90", "#ae8376")}
      {box(10, 65, 47, 200, 182, 12, "url(#linen)", "#d6ac95", "#ba8c79", 5)}
      {box(70, 65, 58, 13, 182, 6, "#fff1da", "#d4ad9a", "#caa595", 3)}
      {box(153, 64, 59, 40, 184, 3, "#ae614d", "#934335", "#89442d")}
      {box(153, 246, 27, 40, 2, 32, "#b46b58", "#985444", "#9c5b4c")}
      {[76, 158].map((y) => (
        <g key={y}>
          {box(13, y, 59, 41, 77, 14, "url(#linen)", "#dbb399", "#bd9785", 8)}
          {box(36, y + 10, 59, 26, 54, 12, "#f7dbc4", "#e8c9af", "#d6ae97", 7)}
        </g>
      ))}
      {box(225, 110, 4, 37, 118, 19, "#845754", "#603941", "#4a3038")}
      {box(221, 107, 23, 45, 124, 12, "#cd8569", "#a65b4d", "#97544b", 5)}
      <g transform="translate(593 339)">
        <path d="M-17-32h34l-5 32h-24z" fill="#c18866" />
        <ellipse cy="-32" rx="17" ry="7" fill="#4b3636" />
        {[-58, -36, -12, 12, 39, 60].map((a, i) => (
          <path
            key={a}
            transform={"rotate(" + a + " 0 -32)"}
            d="M0-32Q-21-63 0-88Q16-57 0-32"
            fill={["#334a44", "#5f8169", "#819672"][i % 3]}
          />
        ))}
      </g>
    </svg>
  );
});

export function RoomMap({ lights, shade, sheer, tv, open, busy, toggleLamp }: Props) {
  const on = (name: string) => lights.some((l) => l.name === name && l.state === "on");
  const lit = lights.filter((l) => l.state === "on").length;
  return (
    <div className="model-space">
      <Illustration
        lampL={on("Left pendant")}
        lampR={on("Right pendant")}
        cove={on("Cove")}
        ceiling={on("Ceiling")}
        night={on("Night")}
        closed={shade === "closed"}
        sheer={sheer === "closed"}
        tv={!!tv}
      />
      {/* Native buttons follow the drawing's viewBox as the tablet rotates. */}
      <button className="room-target bed-area" aria-label={t("Wake-up alarm")} onClick={() => open("Wake-up alarm")} />
      <button className="room-target window-area" aria-label={t("Shades")} onClick={() => open("Shades")} />
      <button className="room-target television-area" aria-label={t("Room TV")} onClick={() => open("TV remote")} />
      {["Left pendant", "Right pendant"].map((name, index) => {
        const lamp = lights.find((l) => l.name === name);
        return (
          <button
            key={name}
            className={"room-target " + (index ? "right-lamp" : "left-lamp")}
            aria-label={t(name)}
            aria-pressed={lamp?.state ? lamp.state === "on" : undefined}
            disabled={busy}
            onClick={() => lamp?.state ? toggleLamp(name, lamp.state !== "on") : open("Lighting")}
          />
        );
      })}
      {lights.some((l) => l.state) && (
        <button className="pin lamp" aria-label={t("Lighting")} onClick={() => open("Lighting")}>
          <Lightbulb />
          {t("{n} on", { n: lit })}
        </button>
      )}
      {(shade || sheer) && (
        <button className="pin curtain" aria-label={t("Shades")} onClick={() => open("Shades")}>
          <Blinds />
          {t("Shades")}
        </button>
      )}
      {tv !== undefined && (
        <button className="pin screen-pin" aria-label={t("TV remote")} onClick={() => open("TV remote")}>
          <Tv />
          {t("TV")}
        </button>
      )}
    </div>
  );
}
