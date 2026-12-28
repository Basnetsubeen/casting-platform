/** Decorative skyline. All operational readings stay in the adjacent HTML. */
export default function PropertyScene() {
  return <svg className="op-sky" viewBox="0 0 520 160" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id="harbour" x2="0" y2="1">
        <stop stopColor="#164c5c" /><stop offset=".68" stopColor="#5ba09d" /><stop offset="1" stopColor="#efb681" />
      </linearGradient>
      <linearGradient id="twilight">
        <stop stopColor="#103544" /><stop offset="1" stopColor="#103544" stopOpacity="0" />
      </linearGradient>
      <pattern id="facade" width="22" height="24" patternUnits="userSpaceOnUse">
        <path stroke="#83bebb" strokeOpacity=".5" d="M0 0H22M1 0V24" />
        <path fill="#386274" d="M5 4h6v6H5zM13 4h5v6h-5zM5 15h6v6H5z" />
        <path fill="#ffd697" d="M13 15h5v6h-5z" />
      </pattern>
    </defs>
    <path fill="url(#harbour)" d="M0 0H520V160H0z" />
    <circle cx="258" cy="83" r="42" fill="#ffe0a6" />
    <path stroke="#f5edcd" opacity=".65" d="M112 58h108m-89 5h45m90 18h59m-38-4h45M395 21h89" />
    <path fill="#43787c" d="M0 128L92 93l40 6 30-15 26 4 43 24 41-16 46-1 39-24 94 18 69-33v104H0Z" />
    <path fill="#245468" d="M0 160V98h118v14h50V74h24v32h18v15h47v-11h20V87h22v19h136v-7h85v61Z" />
    {[[316,58,44],[360,30,66],[426,74,44],[478,103,44],[214,126,88]].map(([x,y,w]) =>
      <g key={x}>
        <path fill="#0e3040" d={`M${x} ${y}h${w}v${160-y}h${-w}z`} />
        <rect x={x} y={y} width={w} height={160-y} fill="url(#facade)" />
        <path d={`M${x-3} ${y}h${w+6}`} stroke="#f7d599" strokeWidth="2" />
      </g>)}
    <path fill="#102f40" d="M369 29v-9h46v9M380 20v-8h25v8" />
    <path stroke="#ffdfa8" strokeWidth="1.5" d="M380 20h25m-10-8V4M352 39h81M309 68h51" />
    <path fill="#103544" d="M0 160v-19l106-22 127 27 88-7 60 8 49-23 90 10v26Z" />
    <path fill="url(#twilight)" d="M0 0h295v160H0z" />
  </svg>;
}
