import { useEffect, useState } from "react";

declare global {
  interface Window {
    relay: { status(): Promise<{ python: string }> };
  }
}

export function App() {
  const [status, setStatus] = useState("后台未连接");
  useEffect(() => {
    window.relay
      .status()
      .then((info) => setStatus("本地运行 · Python " + info.python))
      .catch(() => setStatus("后台未连接"));
  }, []);
  return (
    <main style={{ margin: 80, fontFamily: "system-ui" }}>
      <h1>Relay</h1>
      <p>{status}</p>
    </main>
  );
}
