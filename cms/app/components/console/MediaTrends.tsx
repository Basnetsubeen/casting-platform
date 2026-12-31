import { Panel, Table } from "../gateway/kit";
import { mediaTrends, type Audience } from "../../lib/media-trends";
export function MediaTrends({ samples, kind }: { samples: Audience[]; kind: "channel" | "app" }) {
  const trends = mediaTrends(samples);
  const fmt = (n: number) => (n / 60).toFixed(1) + " min";
  return (
    <Panel
      title={kind === "app" ? "Casting engagement" : "TV and radio engagement"}
      note="Last seven complete service days vs the previous seven. At least 20 starts on three days in each week. Totals are anonymous."
    >
      {!trends.length ? (
        <p className="cx-pad">Waiting for comparable playback activity in both weeks.</p>
      ) : (
        <>
          <Table
            head={[kind === "app" ? "App" : "Channel", "Starts", "Time per start", "Previous", "Change"]}
            empty="No activity"
          >
            {trends.slice(0, 10).map((r) => (
              <tr key={r.key}>
                <td>{r.name}</td>
                <td>{r.current.starts}</td>
                <td>{fmt(r.mean)}</td>
                <td>{fmt(r.before)}</td>
                <td>
                  <strong className={r.loss ? "status status-degraded" : ""}>
                    {r.loss ? "Review · " : ""}
                    {Math.round(r.change * 100)}%
                  </strong>
                </td>
              </tr>
            ))}
          </Table>
          <p className="cx-pad">
            Review means time per start fell by at least half from a baseline of five minutes or more. Check{" "}
            {kind === "channel"
              ? "stream health, schedule changes and channel switching"
              : "receiver status and app versions"}{" "}
            before attributing the change to a fault.{" "}
            {kind === "channel" && "Viewing time counts complete five-minute intervals."}
          </p>
        </>
      )}
    </Panel>
  );
}
