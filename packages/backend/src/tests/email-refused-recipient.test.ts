// A mail server can take the copies of an email and still refuse the customer's
// address. That send failed, even though the server accepted the message.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { closeDatabase, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { sendEmail, setTenantSmtpResolver } from "../services/email.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-email-refused-recipient.db";
let server: Server;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  resetEnvCache();
  initDatabase();
  runMigrations();
  server = createServer((sock) => {
    let buf = "";
    let inData = false;
    sock.write("220 test.example ESMTP\r\n");
    sock.on("data", (data) => {
      buf += data.toString("latin1");
      let end = buf.indexOf("\r\n");
      while (end >= 0) {
        const line = buf.slice(0, end);
        buf = buf.slice(end + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            sock.write("250 OK\r\n");
          }
        } else if (/^RCPT TO:<gone@/i.test(line)) {
          sock.write("550 5.1.1 No such user\r\n");
        } else if (/^DATA/i.test(line)) {
          inData = true;
          sock.write("354 Go ahead\r\n");
        } else if (/^QUIT/i.test(line)) {
          sock.end("221 bye\r\n");
        } else {
          sock.write("250 OK\r\n");
        }
        end = buf.indexOf("\r\n");
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  setTenantSmtpResolver(async () => ({
    host: "127.0.0.1",
    port,
    secure: false,
    fromAddress: "billing@example.com",
  }));
});

afterAll(() => {
  setTenantSmtpResolver(null);
  server.close();
  closeDatabase();
  for (const s of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + s);
    } catch {}
  }
});

const email = { subject: "Invoice", html: "<p>Invoice</p>", text: "Invoice" };

test("a refused customer fails the send although a copy was taken", async () => {
  expect(await sendEmail({ ...email, to: "Gone@acme.test", cc: ["boss@acme.test"] })).toEqual({
    success: false,
    error: "The mail server refused Gone@acme.test",
    cc_delivered: true,
  });
  expect(await sendEmail({ ...email, to: "gone@acme.test", bcc: ["archive@acme.test"] })).toEqual({
    success: false,
    error: "The mail server refused gone@acme.test",
  });
});

test("a refused copy leaves the send a success", async () => {
  expect(await sendEmail({ ...email, to: "ann@acme.test", cc: ["gone@acme.test"] })).toEqual({
    success: true,
  });
});
