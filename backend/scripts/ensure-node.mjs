const [major, minor] = process.versions.node.split(".").map(Number);
if (!(major > 24 || (major === 24 && minor >= 6))) {
  console.error("The backend requires Node 24.6+ with ML-DSA and hybrid TLS support.");
  process.exit(1);
}
