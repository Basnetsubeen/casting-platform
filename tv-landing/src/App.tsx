import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";

type LandingPageData = {
  id: string;
  hotelName: string;
  subtitle: string;
  welcomeTitle: string;
  welcomeMessage?: string;
  guestName?: string;
  logoUrl?: string;
  backgroundImageUrl?: string;
  primaryColor: string;
  secondaryColor: string;
  tertiaryColor: string;
  quaternaryColor: string;
  showTemperature: boolean;
  showDateTime: boolean;
  instructions: Array<{
    id: string;
    stepNumber: number;
    title: string;
    description: string;
    sortOrder: number;
  }>;
};

type PairingPayload = {
  roomNumber: string;
  pairingCode: string;
  expiresAt: string;
};

const ROOM_NUMBER =
  new URLSearchParams(window.location.search).get("room") ?? "101";
const API_BASE = import.meta.env.VITE_BACKEND_URL ?? "http://localhost:4000";
const CASTING_PROXY_BASE =
  import.meta.env.VITE_CASTING_PROXY_URL ?? "http://localhost:4100";

function generateGuestDeviceId() {
  const cached = window.localStorage.getItem("guestDeviceId");
  if (cached) return cached;
  const newId = `${crypto.randomUUID()}`;
  window.localStorage.setItem("guestDeviceId", newId);
  return newId;
}

function WelcomePage({ data }: { data: LandingPageData }) {
  const [currentTime, setCurrentTime] = useState(new Date());
  const [temperature] = useState(18); // Mock temperature, can be fetched from API

  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  const formattedTime = currentTime.toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const formattedDate = currentTime.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  });

  return (
    <div
      style={{
        minHeight: "100vh",
        background: data.backgroundImageUrl
          ? `linear-gradient(135deg, rgba(0,0,0,0.5), rgba(0,0,0,0.3)), url('${data.backgroundImageUrl}')`
          : `linear-gradient(135deg, ${data.primaryColor} 0%, ${data.secondaryColor} 100%)`,
        backgroundSize: "cover",
        backgroundPosition: "center",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: "40px",
        fontFamily: "Inter, Arial, sans-serif",
        color: "white",
        position: "relative",
        overflow: "hidden",
      }}
    >
      {/* Header */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
        }}
      >
        <div>
          {data.logoUrl && (
            <img
              src={data.logoUrl}
              alt="Hotel Logo"
              style={{ height: "80px", marginBottom: "20px" }}
            />
          )}
          <h1
            style={{
              margin: "0 0 10px 0",
              fontSize: "48px",
              fontWeight: "bold",
            }}
          >
            {data.hotelName}
          </h1>
          <p style={{ margin: "0", fontSize: "20px", opacity: 0.9 }}>
            {data.subtitle}
          </p>
        </div>
        <div style={{ textAlign: "right", fontSize: "18px", lineHeight: 1.6 }}>
          {data.showDateTime && (
            <>
              <div style={{ fontSize: "32px", fontWeight: "bold" }}>
                {formattedTime}
              </div>
              <div>{formattedDate}</div>
            </>
          )}
          {data.showTemperature && (
            <div style={{ marginTop: "10px", fontSize: "24px" }}>
              🌡️ {temperature}°C
            </div>
          )}
        </div>
      </div>

      {/* Welcome Title */}
      <div style={{ textAlign: "center", marginBottom: "60px" }}>
        <h2
          style={{ fontSize: "56px", margin: "0 0 20px 0", fontWeight: "bold" }}
        >
          {data.welcomeTitle}
          {data.guestName && `, ${data.guestName}`}
        </h2>
        {data.welcomeMessage && (
          <p style={{ fontSize: "24px", margin: "0", opacity: 0.95 }}>
            {data.welcomeMessage}
          </p>
        )}
      </div>

      {/* Instructions */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(4, 1fr)",
          gap: "30px",
          marginBottom: "40px",
        }}
      >
        {data.instructions.map((instruction, idx) => {
          const colors = [
            data.primaryColor,
            data.secondaryColor,
            data.tertiaryColor,
            data.quaternaryColor,
          ];
          const bgColor = colors[idx % colors.length];

          return (
            <div
              key={instruction.id}
              style={{
                background: `${bgColor}40`,
                border: `2px solid ${bgColor}`,
                borderRadius: "12px",
                padding: "24px",
                textAlign: "center",
                backdropFilter: "blur(10px)",
              }}
            >
              <div
                style={{
                  width: "60px",
                  height: "60px",
                  background: bgColor,
                  borderRadius: "50%",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  margin: "0 auto 16px",
                  fontSize: "32px",
                  fontWeight: "bold",
                }}
              >
                {instruction.stepNumber}
              </div>
              <h3
                style={{
                  margin: "12px 0",
                  fontSize: "18px",
                  fontWeight: "bold",
                }}
              >
                {instruction.title}
              </h3>
              <p style={{ margin: "0", fontSize: "14px", opacity: 0.9 }}>
                {instruction.description}
              </p>
            </div>
          );
        })}
      </div>

      {/* Footer */}
      <div style={{ textAlign: "center", opacity: 0.7, fontSize: "14px" }}>
        Powered by Hotel Cast System
      </div>
    </div>
  );
}

function PairPage() {
  const params = new URLSearchParams(window.location.search);
  const [roomNumber, setRoomNumber] = useState(params.get("room") ?? "");
  const [pairingCode, setPairingCode] = useState(params.get("code") ?? "");
  const [status, setStatus] = useState<string>("");

  const onPair = async () => {
    setStatus("Pairing in progress...");
    const guestDeviceId = generateGuestDeviceId();
    const pairRes = await fetch(`${API_BASE}/api/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pairingCode, guestDeviceId }),
    });
    const pairPayload = await pairRes.json();
    if (!pairRes.ok) {
      setStatus(pairPayload.message ?? "Pairing failed");
      return;
    }

    const discoveryRes = await fetch(
      `${CASTING_PROXY_BASE}/api/proxy/discovery/${pairPayload.guestSessionId}`,
      {
        headers: {
          Authorization: `Bearer ${pairPayload.proxyToken}`,
          "x-guest-device-id": guestDeviceId,
        },
      },
    );

    if (!discoveryRes.ok) {
      setStatus("Paired, but discovery authorization failed");
      return;
    }
    const discoveryPayload = await discoveryRes.json();
    setStatus(
      `Paired to Room ${discoveryPayload.roomNumber}. Chromecast target: ${discoveryPayload.chromecastIp}. You can cast now.`,
    );
  };

  return (
    <div
      style={{
        maxWidth: 460,
        margin: "0 auto",
        padding: 20,
        fontFamily: "Inter, Arial, sans-serif",
      }}
    >
      <h1>Pair This Device</h1>
      <p>Enter the room details shown on the TV.</p>
      <label style={{ display: "block", marginBottom: 10 }}>
        Room Number
        <input
          value={roomNumber}
          onChange={(e) => setRoomNumber(e.target.value)}
          style={{ display: "block", width: "100%", marginTop: 6, padding: 8 }}
        />
      </label>
      <label style={{ display: "block", marginBottom: 12 }}>
        Pairing Code
        <input
          value={pairingCode}
          onChange={(e) => setPairingCode(e.target.value)}
          style={{ display: "block", width: "100%", marginTop: 6, padding: 8 }}
        />
      </label>
      <button onClick={onPair} style={{ padding: "10px 14px" }}>
        Pair and Enable Cast
      </button>
      <p style={{ marginTop: 14 }}>{status}</p>
    </div>
  );
}

export function App() {
  const params = new URLSearchParams(window.location.search);
  const [landingPageData, setLandingPageData] = useState<LandingPageData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const loadLandingPage = async () => {
      try {
        const res = await fetch(`${API_BASE}/api/landing-page`);
        if (!res.ok) throw new Error("Failed to load landing page");
        const data = await res.json();
        setLandingPageData(data);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load landing page");
        console.error("Landing page error:", err);
      }
    };

    loadLandingPage();
    // Reload every 30 seconds to get updated content
    const interval = setInterval(loadLandingPage, 30000);
    return () => clearInterval(interval);
  }, []);

  // If a pairing code is in the URL, show pairing page
  if (params.has("code") || params.has("room")) {
    return <PairPage />;
  }

  if (error) {
    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          height: "100vh",
          background: "linear-gradient(135deg, #667eea 0%, #764ba2 100%)",
          color: "white",
          fontFamily: "Inter, Arial, sans-serif",
          flexDirection: "column"
        }}
      >
        <h1>Error Loading Landing Page</h1>
        <p>{error}</p>
      </div>
    );
  }

  if (!landingPageData) {
    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          height: "100vh",
          background: "linear-gradient(135deg, #667eea 0%, #764ba2 100%)",
          color: "white",
          fontFamily: "Inter, Arial, sans-serif"
        }}
      >
        <div style={{ textAlign: "center" }}>
          <div
            style={{
              fontSize: "48px",
              marginBottom: "20px",
              animation: "spin 1s linear infinite"
            }}
          >
            ⏳
          </div>
          <p>Loading welcome page...</p>
        </div>
      </div>
    );
  }

  return <WelcomePage data={landingPageData} />;
}
        <p>Use your remote D-pad to navigate menu and Cast button.</p>
      </div>
    </div>
  );
}
