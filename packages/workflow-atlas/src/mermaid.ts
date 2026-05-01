export interface MermaidSyntaxResult {
  readonly ok: boolean;
  readonly message?: string;
}

export async function validateMermaidSyntax(source: string): Promise<MermaidSyntaxResult> {
  try {
    await installDompurifyParseShim();
    const mermaid = (await import("mermaid")).default;
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict"
    });
    await mermaid.parse(source, { suppressErrors: false });
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    };
  }
}

async function installDompurifyParseShim(): Promise<void> {
  const module = (await import("dompurify")) as {
    readonly default: {
      sanitize?: (value: string) => string;
      addHook?: (hookName: string, callback: (node: unknown) => void) => void;
    };
  };
  const dompurify = module.default;

  dompurify.sanitize ??= (value: string) => value;
  dompurify.addHook ??= () => {};
}
