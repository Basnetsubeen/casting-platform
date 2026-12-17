export function Horizon() {
  return (
    <svg aria-hidden="true" className="tv-horizon" viewBox="0 0 600 410" preserveAspectRatio="xMidYMid slice">
      <defs>
        <linearGradient id="sky" x2="0" y2="1">
          <stop stopColor="#195161" />
          <stop offset=".64" stopColor="#7fb9b2" />
          <stop offset="1" stopColor="#f4dba4" />
        </linearGradient>
        <linearGradient id="water" x2="0" y2="1">
          <stop stopColor="#447f86" />
          <stop offset="1" stopColor="#092d40" />
        </linearGradient>
        <pattern id="windows" width="9" height="11" patternUnits="userSpaceOnUse">
          <path d="M2 0h3v5H2" fill="#ffe9ab" opacity=".64" />
        </pattern>
      </defs>
      <path fill="url(#sky)" d="M0 0h600v258H0z" />
      <circle cx="395" cy="171" r="61" fill="#fff4cc" />
      <path fill="#83a5a0" d="M0 149l109 25 39-12 118 50 66-10 74 19 134-63 60-5v110H0" />
      <path fill="#527e82" d="M0 201l159-16 196 53 84-12 69-33 25 6 67-28v98H0" />
      <path fill="#18465a" d="M0 244h32v-68h30v-22h16v39h21V91l26-9v95h19v-53h12v-9h9V68h2v47h9v9h12v90h19v-53h23v43h25v16h36v36H0" />
      <path fill="url(#windows)" d="M40 225v-42h15v32h50V100h14v124h34v-89h26v94h33v-59h10v65Z" />
      <path fill="#113445" d="M0 209l102 24 73-7 103 21 89 9 169-30 64-29v70H0" />
      <path fill="url(#water)" d="M0 256h600v154H0z" />
      <g stroke="#d5f3ed" fill="none" strokeLinecap="round">
        <path opacity=".55" d="M246 84h63m-34 6h72m126 38h80m-48 5h58M28 67h88" />
        <path d="M324 52q10 0 14 7 4-7 12-7m26 27q7 0 10 5 4-5 10-5" />
        {[0,1,2,3,4,5,6,7,8,9,10].map(i => (
          <path key={i} opacity={0.95-i*.075} stroke="#ffedbf" strokeWidth={2}
            d={`M${371+Math.sin(i*4)*19} ${261+i*6}h${52-i*3}m10 0h9m-128 3h22m-194 4h45`} />
        ))}
      </g>
      <path fill="#fff0cb" d="M212 310l36-64v64zm41-52 17 52h-17zM486 285l17-37v37z" />
      <path fill="#071e32" d="M203 314h75l-12 7h-54zm278-26h32l-6 4h-21zM0 337q99 14 166 44t194 29H0M600 318l-93 28-77 11-130 53h300" />
    </svg>
  );
}
