import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { App } from "./App";

it("renders the group-chat-focused initial state without a desktop bridge", () => {
  const html = renderToStaticMarkup(<App />);
  expect(html).toContain("<h1>Relay</h1>");
  expect(html).toContain("新建群聊");
  expect(html).toContain("创建你的第一个协作群聊");
  expect(html).toContain("后台未连接");
  expect(html).not.toContain("副本整理");
});
