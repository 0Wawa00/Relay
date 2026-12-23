import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { App } from "./App";

it("renders the initial disconnected state without a desktop bridge", () => {
  const html = renderToStaticMarkup(<App />);
  expect(html).toContain("<h1>Relay</h1>");
  expect(html).toContain("后台未连接");
});
