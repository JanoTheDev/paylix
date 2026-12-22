import { readFileSync } from "node:fs";

const HTML_ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/**
 * Fills in `{{name}}`. In a template that is an HTML page the values are
 * escaped: team and person names are typed by strangers.
 */
export function renderString(
  template: string,
  variables: Record<string, string>,
): string {
  const isHtml = /^\s*<(!doctype html|html)/i.test(template);
  return template.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (match, key) => {
    if (!Object.hasOwn(variables, key)) return match;
    const value = variables[key];
    return isHtml ? value.replace(/[&<>"']/g, (c) => HTML_ENTITIES[c]) : value;
  });
}

export function renderTemplate(
  templatePath: string,
  variables: Record<string, string>,
): string {
  return renderString(readFileSync(templatePath, "utf8"), variables);
}
