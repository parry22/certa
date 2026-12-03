export function Code({ children }: { children: string }) {
  return (
    <pre className="code">
      <code>{children.replace(/^\n/, "")}</code>
    </pre>
  );
}
