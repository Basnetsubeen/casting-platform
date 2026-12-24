import type { Network } from "./networks.js";
import type { Policy } from "./policy.js";

/** File types staff can stop from being downloaded. Known by content where the format allows it, else by name. */
export const FILE_TYPES: { id: string; name: string; note: string; starts?: string[]; names?: string[] }[] = [
  { id: "programs", name: "Programs", note: "Windows, Mac and Linux programs and installers", starts: ["MZ", "|7f|ELF", "|cf fa ed fe|", "|ce fa ed fe|", "|ca fe ba be 00 00 00 02|"], names: ["exe", "msi", "msix", "scr", "com", "pkg", "deb", "rpm", "appimage"] },
  { id: "scripts", name: "Scripts", note: "Files that run commands", names: ["ps1", "psm1", "vbs", "vbe", "bat", "cmd", "hta", "wsf", "jse", "lnk", "jar", "sh"] },
  { id: "macros", name: "Office files with macros", note: "Word and Excel files that can run code", names: ["docm", "dotm", "xlsm", "xltm", "xlsb", "pptm", "ppam", "xll"] },
  { id: "archives", name: "Archives", note: "Zip, RAR and 7-Zip, which can hide other files", starts: ["Rar!|1a 07|", "7z|bc af 27 1c|"], names: ["zip", "rar", "7z", "cab", "ace", "tgz"] },
  { id: "disks", name: "Disk images", note: "Often used to get past other checks", names: ["iso", "img", "vhd", "vhdx", "dmg", "wim"] },
  { id: "android", name: "Android apps", note: "Apps from outside the app store", names: ["apk", "xapk", "apks"] },
];
export const FILE_IDS = FILE_TYPES.map((f) => f.id) as [string, ...string[]];
export const FILE_SID = 8_900_000;

/** Engine rules that stop chosen downloads. They read plain web and file transfers, and HTTPS where it is opened. */
export function fileRules(policy: Policy, networks: Network[]): string {
  const lines: string[] = [];
  for (const [position, net] of networks.entries())
    for (const type of FILE_TYPES.filter((f) => policy.files[net.id]?.includes(f.id))) {
      const home = net.inner ? `[${net.subnet},${net.inner}]` : net.subnet;
      const matches = [...(type.starts ?? []).map((s) => `file.data; content:"${s}"; startswith;`), ...(type.names?.length ? [`file.name; pcre:"/\\.(?:${type.names.join("|")})(?:$|[?\\x3b])/i";`] : [])];
      // Two bytes start many harmless things too, so a Windows program must also carry its inner header.
      for (const proto of ["http", "http2", "ftp-data"])
        for (const [i, match] of matches.entries()) {
          // The engine can't read file names in HTTP/2. Opened connections only use it when a device speaks nothing else.
          if (proto === "http2" && match.startsWith("file.name")) continue;
          lines.push(`drop ${proto} any any -> ${home} any (msg:"File control"; flow:established,to_client; ${match.replace('content:"MZ"; startswith;', 'content:"MZ"; startswith; content:"PE|00 00|"; within:1024;')} threshold:type limit, track by_dst, count 1, seconds 10; metadata:file ${type.id}, net ${net.id}; sid:${FILE_SID + position * 1000 + FILE_TYPES.indexOf(type) * 50 + ["http", "http2", "ftp-data"].indexOf(proto) * 16 + i}; rev:1;)`);
        }
    }
  return lines.join("\n") + (lines.length ? "\n" : "");
}
