import { SDK_METHODS, type ApiOperation, type SdkMethod } from "@paylix/config/api-contract";
import openapi from "@/openapi.json";
import { EXAMPLE_BODIES } from "@/lib/api-examples";
import { FIELD_NOTES } from "@/lib/field-notes";
import { CodeBlock, P, Sample, SectionHeading, SubsectionHeading, Table } from "@/components/docs";

interface Schema {
  type?: string | string[];
  format?: string;
  enum?: string[];
  const?: unknown;
  description?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  anyOf?: Schema[];
  additionalProperties?: Schema | boolean;
}

interface Operation {
  parameters: { name?: string; in?: string; schema?: Schema }[];
  requestBody?: { content: { "application/json": { schema: Schema } } };
  responses: Record<string, { content?: { "application/json": { schema: Schema } } }>;
}

const paths = openapi.paths as unknown as Record<string, Record<string, Operation>>;
const EXAMPLE_ID = "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a00";

function typeName(schema: Schema): string {
  // A nullable field can come as `["string", "null"]`.
  if (Array.isArray(schema.type)) {
    return schema.type.map((type) => typeName(type === "null" ? { type } : { ...schema, type })).join(" or ");
  }
  if (schema.anyOf) return schema.anyOf.map(typeName).join(" or ");
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  // The list of event names has a page of its own.
  if (schema.enum) return schema.enum.length > 10 ? "string" : schema.enum.map((v) => `"${v}"`).join(" or ");
  if (schema.type === "array") return `${schema.items?.properties ? "object" : typeName(schema.items ?? {})}[]`;
  if (schema.format === "uuid" || schema.format === "date-time") return schema.format === "uuid" ? "uuid" : "date";
  return schema.type ?? "any";
}

/** One row per field; the fields of objects inside it follow as `prices[].amount`. */
function fieldRows(method: string, schema: Schema, showRequired: boolean, prefix = ""): string[][] {
  return Object.entries(schema.properties ?? {}).flatMap(([name, field]) => {
    const path = prefix + name;
    const note = FIELD_NOTES[`${method}.${path}`] ?? FIELD_NOTES[path] ?? field.description ?? "";
    const required = showRequired && schema.required?.includes(name);
    const inner = field.type === "array" ? field.items : field;
    return [
      [`\`${path}\``, typeName(field), required ? `**Required.** ${note}` : note],
      ...(inner?.properties
        ? fieldRows(method, inner, showRequired, `${path}${field.type === "array" ? "[]" : ""}.`)
        : []),
    ];
  });
}

function curl(method: SdkMethod, op: ApiOperation): string {
  const body = EXAMPLE_BODIES[method];
  return [
    `curl ${op.verb === "GET" ? "" : `-X ${op.verb} `}"$PAYLIX_URL${op.path.replace("{id}", EXAMPLE_ID)}"`,
    `  -H "Authorization: Bearer $PAYLIX_SECRET_KEY"`,
    ...(body
      ? [`  -H "Content-Type: application/json"`, `  -d '${JSON.stringify(body, null, 2).replace(/\n/g, "\n  ")}'`]
      : []),
  ].join(" \\\n");
}

function Method({ method }: { method: SdkMethod }) {
  const op: ApiOperation = SDK_METHODS[method];
  const spec = paths[op.path][op.verb.toLowerCase()];
  const query = spec.parameters.filter((p) => p.in === "query" && p.name);
  const body = spec.requestBody?.content["application/json"].schema;
  const [, success] = Object.entries(spec.responses).find(([status]) => status.startsWith("2")) ?? [];
  const answer = success?.content?.["application/json"].schema ?? {};
  // The rows of a list are what a reader looks for.
  const rows = op.list === "array" ? answer.items : answer;
  const answerRows = fieldRows(method, rows ?? {}, false);

  return (
    <>
      <SectionHeading id={method}>{`${method}()`}</SectionHeading>
      <P>{op.summary}</P>
      <Sample file={`api/${op.group}.ts#${method}`} />
      <CodeBlock language="bash" filename={`${op.verb} ${op.path}`}>
        {curl(method, op)}
      </CodeBlock>
      {(query.length > 0 || body) && (
        <>
          <SubsectionHeading id={`${method}-parameters`}>Parameters</SubsectionHeading>
          <Table
            head={["Name", "Type", "Description"]}
            rows={[
              ...query.map((p) => [
                `\`${p.name}\``,
                typeName(p.schema ?? {}),
                FIELD_NOTES[p.name as string] ?? p.schema?.description ?? "",
              ]),
              ...(body ? fieldRows(method, body, true) : []),
            ]}
          />
        </>
      )}
      <SubsectionHeading id={`${method}-answer`}>
        {op.list === "array" ? "Each row of the answer" : "Answer"}
      </SubsectionHeading>
      <Table head={["Name", "Type", "Description"]} rows={answerRows} />
    </>
  );
}

/** Every SDK method of one group with its route, from the contract and the OpenAPI file. */
export function ApiGroup({ group }: { group: ApiOperation["group"] }) {
  const methods = (Object.keys(SDK_METHODS) as SdkMethod[]).filter(
    (name) => SDK_METHODS[name].group === group,
  );
  return methods.map((method) => <Method key={method} method={method} />);
}
