// Asks each service for its status. Run it in the container: node check.mjs
import assert from "node:assert/strict";
import { ask } from "./device-status/dist/request.js";

const get = async (socket, path) => {
  const { status, body } = await ask(`/run/appliance-local/${socket}.sock`, "GET", path);
  assert.equal(status, 200, socket + path);
  return body;
};
const [devices, security, panel, portal] = await Promise.all([get("device-manager", "/devices"), get("security", "/status"), get("status", "/status"), get("portal", "/health")]);
// Staff may delete the pretend devices, so an empty list is not a fault.
assert(!devices.length || devices.some((d) => d.state.status !== "offline"), "every pretend device is offline");
assert(security.networks.length && security.state !== "down", "traffic security");
assert.equal(panel.ports.length, 6);
assert(portal);
console.log(`${devices.length} devices, security ${security.state}, light ${panel.light.state}`);
