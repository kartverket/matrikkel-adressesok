import { Client, errors, type estypes } from "@elastic/elasticsearch";
import { HttpConnection } from "@elastic/transport";
import type { ElasticAddressDocument } from "@matrikkel/shared-schema";
import type { Logger } from "pino";
import type { AppConfig } from "./config";

/**
 * Klientgrensesnittet flater ut `query`/`from`/`size`/`sort`/`_source`
 * på toppnivå (ikke pakket inn i `body`), så søkebodyen speiler det.
 */
export type ElasticsearchSearchBody = estypes.SearchRequest;

export type ElasticsearchQuery = NonNullable<ElasticsearchSearchBody["query"]>;

export type ElasticsearchHit = {
  _source: ElasticAddressDocument;
  sort?: number[];
};

export type ElasticsearchResult = {
  total: number;
  hits: ElasticsearchHit[];
};

function assertValidPagination(body: ElasticsearchSearchBody): void {
  for (const key of ["size", "from"] as const) {
    const value = body[key];
    if (value !== undefined && (!Number.isInteger(value) || value < 0)) {
      throw new Error(`Invalid Elasticsearch search parameter ${key}: ${value}`);
    }
  }
}

export class ElasticsearchClient {
  private readonly client: Client;

  constructor(
    private readonly config: AppConfig["elasticsearch"],
    private readonly logger: Logger,
  ) {
    this.client = new Client({
      node: config.url,
      Connection: HttpConnection,
      ...(config.apiKey ? { auth: { apiKey: config.apiKey } } : {}),
    });
  }

  async search(body: ElasticsearchSearchBody): Promise<ElasticsearchResult> {
    assertValidPagination(body);
    let response: estypes.SearchResponse<ElasticAddressDocument>;
    try {
      response = await this.client.search<ElasticAddressDocument>({
        index: this.config.alias,
        ...body,
      });
    } catch (err) {
      this.logSearchFailure(err, body);
      throw err;
    }
    const total =
      typeof response.hits.total === "number"
        ? response.hits.total
        : (response.hits.total?.value ?? 0);
    return { total, hits: response.hits.hits as ElasticsearchHit[] };
  }

  private logSearchFailure(err: unknown, body: ElasticsearchSearchBody): void {
    if (!(err instanceof errors.ResponseError)) return;
    this.logger.error(
      {
        elasticStatus: err.statusCode,
        rootCause: (err.meta.body as { error?: { root_cause?: unknown } } | undefined)?.error
          ?.root_cause,
        search: { size: body.size, from: body.from },
        err,
      },
      "Elasticsearch rejected search request",
    );
  }

  async isReady(): Promise<boolean> {
    try {
      await this.client.cluster.health({ local: true });
      return true;
    } catch (err) {
      this.logger.warn({ err }, "Elasticsearch readiness check failed");
      return false;
    }
  }
}
