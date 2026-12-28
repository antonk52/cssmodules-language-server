import ts from 'typescript';
import type {TextDocument} from 'vscode-languageserver-textdocument';

// Bind only this document. Resolving the CSS file and the rest of the project
// is unnecessary to tell an import from a local variable with the same name.
function bind(document: TextDocument) {
    const name = document.languageId === 'typescript' ? 'file.ts' : 'file.tsx';
    const source = ts.createSourceFile(
        name,
        document.getText(),
        ts.ScriptTarget.Latest,
        true,
    );
    const options = {noLib: true, noResolve: true, types: []};
    const program = ts.createProgram([name], options, {
        ...ts.createCompilerHost(options),
        getSourceFile: file => (file === name ? source : undefined),
        fileExists: file => file === name,
        readFile: () => undefined,
    });
    return {
        version: document.version,
        source,
        checker: program.getTypeChecker(),
    };
}

const bindings = new WeakMap<TextDocument, ReturnType<typeof bind>>();

function tokenAt(
    node: ts.Node,
    offset: number,
): ts.Identifier | ts.StringLiteral | undefined {
    if (offset < node.getStart() || offset >= node.end) return;
    return ts.isIdentifier(node) || ts.isStringLiteral(node)
        ? node
        : node.forEachChild(child => tokenAt(child, offset));
}

export function namedImport(document: TextDocument, offset: number) {
    const text = document.getText();
    if (!text.includes('import') || !text.includes('{')) return;
    let entry = bindings.get(document);
    if (!entry || entry.version !== document.version) {
        entry = bind(document);
        bindings.set(document, entry);
    }

    const {source, checker} = entry;
    const id = tokenAt(source, offset);
    if (!id) return;

    const symbol = ts.isShorthandPropertyAssignment(id.parent)
        ? checker.getShorthandAssignmentValueSymbol(id.parent)
        : checker.getSymbolAtLocation(id);
    const declaration = ts.isImportSpecifier(id.parent)
        ? id.parent
        : symbol?.declarations?.[0];

    let clause: ts.ImportClause;
    let field: string;
    if (
        declaration &&
        ts.isImportSpecifier(declaration) &&
        !declaration.isTypeOnly
    ) {
        clause = declaration.parent.parent;
        field = (declaration.propertyName ?? declaration.name).text;
    } else if (
        (ts.isPropertyAccessExpression(id.parent) && id.parent.name === id) ||
        (ts.isElementAccessExpression(id.parent) &&
            ts.isStringLiteral(id) &&
            id.parent.argumentExpression === id)
    ) {
        // The default binding in a mixed import can also be used as styles.foo.
        const binding = checker.getSymbolAtLocation(id.parent.expression)
            ?.declarations?.[0];
        if (!binding || !ts.isImportClause(binding)) return;
        clause = binding;
        field = id.text;
    } else {
        return;
    }
    const path = clause.parent.moduleSpecifier;
    if (
        clause.isTypeOnly ||
        !ts.isStringLiteral(path) ||
        !/\.(styl|sass|scss|less|css)$/.test(path.text)
    ) {
        return;
    }
    return {path: path.text, field};
}
