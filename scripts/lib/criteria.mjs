// A ticket's acceptance criteria, as written in its issue.

// What a criterion is called on a pull request: C1, or #46 C1 when it closes several
// tickets. `criterionNamed` reads the second kind of name back; on the ticket itself it is C1.
export const criterionName = (tickets, ticket, id) => (tickets.length > 1 ? `#${ticket} ${id}` : id);

export function criterionNamed(name) {
  const [, ticket, id] = name.match(/^#(\d+) (C\d+)$/) ?? [];
  return id ? { ticket: Number(ticket), id } : null;
}

// The bullets under the issue's "Acceptance criteria" heading, in order.
export function acceptanceCriteria(body) {
  const [, level, rest = ""] = body.replace(/\r\n/g, "\n").split(/^(#{2,})[ \t]*Acceptance criteria[ \t]*$/im);
  // The section runs to the next heading that isn't one of its own subheadings.
  const within = level ? rest.split(new RegExp(`^#{1,${level.length}}[ \\t]`, "m"))[0] : "";
  const found = [];
  let open = false;
  for (const line of within.split("\n")) {
    const bullet = line.match(/^(?:[-*]|\d+\.)[ \t]+(?:\[[ xX]\][ \t]+)?(.+)$/);
    if (bullet) found.push(bullet[1].trim());
    else if (open && /^[ \t]+\S/.test(line)) found[found.length - 1] += ` ${line.trim()}`;
    open = Boolean(bullet) || (open && /^[ \t]+\S/.test(line));
  }
  return found;
}
