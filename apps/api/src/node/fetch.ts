import { lookup } from "node:dns";
import { Agent, fetch as request } from "undici";
import { publicAddress } from "../network";

// Validate the actual address passed to the socket. Never resolve twice.
const dispatcher = new Agent({
  connections: 2,
  connect: {
    lookup(hostname, options, callback) {
      lookup(hostname, { ...options, all: true }, (error, addresses) => {
        if (error) return callback(error, "", 0);
        if (!addresses.length || addresses.some((row) => !publicAddress(row.address)))
          return callback(new Error("Non-public destination"), "", 0);
        if (options.all) return callback(null, addresses);
        callback(null, addresses[0].address, addresses[0].family);
      });
    },
  },
});
export const fetchPage: typeof fetch = async (input, init) => {
  const res = await request(String(input), {
    dispatcher,
    headers: init?.headers as Record<string, string>,
    redirect: "manual",
    signal: init?.signal,
  });
  return res as unknown as Response;
};
