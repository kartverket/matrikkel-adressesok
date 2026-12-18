import { describe, expect, test } from "bun:test";
import pino, { type Logger } from "pino";
import { loadConfig } from "../../src/config";
import { ElasticsearchClient } from "../../src/elasticsearch";

const logger = pino({ enabled: false });

describe("Elasticsearch search", () => {
  test("rejects negative size or from before calling Elasticsearch", async () => {
    const config = loadConfig({ ES_URL: "http://localhost:1" });
    const client = new ElasticsearchClient(config.elasticsearch, logger);
    await expect(client.search({ size: -1 })).rejects.toThrow("size");
    await expect(client.search({ from: -1 })).rejects.toThrow("from");
  });

  test("logs status, root cause and size/from when Elasticsearch rejects the search", async () => {
    const server = Bun.serve({
      port: 0,
      fetch() {
        return Response.json(
          {
            error: {
              type: "illegal_argument_exception",
              reason: "[size] parameter cannot be negative, found [-1]",
              root_cause: [{ type: "illegal_argument_exception", reason: "bad size" }],
            },
            status: 400,
          },
          { status: 400, headers: { "x-elastic-product": "Elasticsearch" } },
        );
      },
    });
    const logged: Record<string, unknown>[] = [];
    const capturing = {
      error: (entry: Record<string, unknown>) => logged.push(entry),
    } as unknown as Logger;

    try {
      const config = loadConfig({ ES_URL: `http://localhost:${server.port}` });
      const client = new ElasticsearchClient(config.elasticsearch, capturing);
      await expect(client.search({ size: 5, from: 10 })).rejects.toThrow();
      expect(logged).toHaveLength(1);
      expect(logged[0]).toMatchObject({
        elasticStatus: 400,
        rootCause: [{ type: "illegal_argument_exception", reason: "bad size" }],
        search: { size: 5, from: 10 },
      });
    } finally {
      server.stop(true);
    }
  });

  test("queries the configured alias and returns documents with their total", async () => {
    const document = { uuid: "adresse-1", adressetekst: "Testveien 1" };
    let path: string | undefined;
    let body: unknown;
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        path = new URL(request.url).pathname;
        body = await request.json();
        return Response.json(
          { hits: { total: { value: 1, relation: "eq" }, hits: [{ _source: document }] } },
          { headers: { "x-elastic-product": "Elasticsearch" } },
        );
      },
    });

    try {
      const config = loadConfig({
        ES_URL: `http://localhost:${server.port}`,
      });
      const client = new ElasticsearchClient(config.elasticsearch, logger);
      const result = await client.search({ query: { match_all: {} }, size: 1 });
      expect(result.total).toBe(1);
      expect(result.hits[0]?._source.uuid).toBe(document.uuid);
      expect(result.hits[0]?._source.adressetekst).toBe(document.adressetekst);
      expect(path).toBe("/ed_adressesok-development/_search");
      expect(body).toMatchObject({ query: { match_all: {} }, size: 1 });
    } finally {
      server.stop(true);
    }
  });

  test("returns an empty result when the alias has no documents", async () => {
    const server = Bun.serve({
      port: 0,
      fetch: () =>
        Response.json(
          { hits: { total: { value: 0, relation: "eq" }, hits: [] } },
          { headers: { "x-elastic-product": "Elasticsearch" } },
        ),
    });

    try {
      const config = loadConfig({
        ES_URL: `http://localhost:${server.port}`,
      });
      const client = new ElasticsearchClient(config.elasticsearch, logger);
      expect(await client.search({ query: { match_all: {} }, size: 1 })).toEqual({
        total: 0,
        hits: [],
      });
    } finally {
      server.stop(true);
    }
  });
});
