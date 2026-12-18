import { createMCPClient } from "@ai-sdk/mcp";
import { dynamicTool, jsonSchema, type JSONSchema7, type ToolSet } from "ai";

import { type Env, envList } from "../env.ts";
import { protectSecret } from "../log.ts";

export type OpenTools = { tools: ToolSet; close(): Promise<void> };

export type McpServer = {
  name: string;
  url: string;
  bearerToken?: string;
  tools: string[];
  contactArgument?: string;
  contactPrefix: string;
};

export function mcpServersFromEnv(env: Env): McpServer[] {
  const names = envList(env.MCP_SERVERS);
  if (new Set(names).size !== names.length)
    throw new Error("MCP_SERVERS has a name more than once");
  return names.map((name) => {
    const prefix = `MCP_${name.toUpperCase()}`;
    const url = env[`${prefix}_URL`];
    if (!url || !URL.canParse(url))
      throw new Error(`${prefix}_URL must be a URL`);
    if (!/^[a-z0-9]+$/.test(name))
      throw new Error(`MCP server name "${name}" must be letters and digits`);
    const bearerToken = env[`${prefix}_BEARER_TOKEN`];
    protectSecret(bearerToken);
    return {
      name,
      url,
      bearerToken,
      tools: envList(env[`${prefix}_TOOLS`]),
      contactArgument: env[`${prefix}_CONTACT_ARGUMENT`] || undefined,
      contactPrefix: env[`${prefix}_CONTACT_PREFIX`] ?? "",
    };
  });
}

export async function checkMcp(server: McpServer) {
  const { client } = await open(server);
  await client.close();
}

export async function connectMcp(
  server: McpServer,
  contact: string,
): Promise<OpenTools> {
  const { client, permitted } = await open(server);
  const tools: ToolSet = {};
  for (const offer of permitted) {
    const bound =
      server.contactArgument && hasArgument(offer, server.contactArgument)
        ? {
            name: server.contactArgument,
            value: server.contactPrefix + contact,
          }
        : undefined;
    tools[offer.name] = toTool(client, offer, bound);
  }
  return { tools, close: () => client.close() };
}

async function open(server: McpServer) {
  const client = await createMCPClient({
    transport: {
      type: "http",
      url: server.url,
      headers: server.bearerToken
        ? { authorization: `Bearer ${server.bearerToken}` }
        : undefined,
    },
    initializationOptions: { timeout: 15_000 },
  });
  try {
    const { tools: offered } = await client.listTools({
      options: { timeout: 15_000 },
    });
    const missing = server.tools.filter(
      (name) => !offered.some((tool) => tool.name === name),
    );
    if (missing.length) {
      throw new Error(
        `MCP server "${server.name}" has no tools ${missing.join(", ")}`,
      );
    }
    const permitted = offered.filter((tool) =>
      server.tools.includes(tool.name),
    );
    const { contactArgument } = server;
    if (
      contactArgument &&
      !permitted.some((offer) => hasArgument(offer, contactArgument))
    ) {
      throw new Error(
        `MCP_${server.name.toUpperCase()}_CONTACT_ARGUMENT: no permitted tool has the argument "${contactArgument}"`,
      );
    }
    return { client, permitted };
  } catch (error) {
    await client.close();
    throw error;
  }
}

type Client = Awaited<ReturnType<typeof createMCPClient>>;
type Offer = Awaited<ReturnType<Client["listTools"]>>["tools"][number];

function hasArgument(offer: Offer, name: string) {
  return Object.hasOwn(schemaOf(offer).properties ?? {}, name);
}

function schemaOf(offer: Offer) {
  return offer.inputSchema as JSONSchema7;
}

function withoutArgument(schema: JSONSchema7, name: string): JSONSchema7 {
  const { [name]: _, ...properties } = schema.properties ?? {};
  return {
    ...schema,
    properties,
    required: schema.required?.filter((required) => required !== name),
  };
}

function toTool(
  client: Client,
  offer: Offer,
  bound?: { name: string; value: string },
) {
  const schema = schemaOf(offer);
  return dynamicTool({
    description: offer.description,
    inputSchema: jsonSchema(
      bound ? withoutArgument(schema, bound.name) : schema,
    ),
    execute: async (input, { abortSignal }) => {
      const {
        isError = false,
        content,
        structuredContent,
      } = await client.callTool({
        name: offer.name,
        arguments: {
          ...(input as Record<string, unknown>),
          ...(bound && { [bound.name]: bound.value }),
        },
        options: { signal: abortSignal },
      });
      return !isError && structuredContent !== undefined
        ? { isError, structuredContent }
        : { isError, content };
    },
  });
}
