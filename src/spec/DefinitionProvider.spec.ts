import path from 'path';
import {pathToFileURL} from 'url';
import {describe, expect, it} from 'vitest';
import {TextDocument} from 'vscode-languageserver-textdocument';
import {CSSModulesDefinitionProvider} from '../DefinitionProvider';

const styleUri = pathToFileURL(path.join(__dirname, 'styles/regular.css')).href;

const namedImport = "import {single as label} from './styles/regular.css';";

async function resolve(source: string) {
    // | marks the cursor position.
    const offset = source.indexOf('|');
    const document = TextDocument.create(
        pathToFileURL(path.join(__dirname, 'test.tsx')).href,
        'typescriptreact',
        1,
        source.replace('|', ''),
    );

    const provider = new CSSModulesDefinitionProvider(false);
    const position = document.positionAt(offset);

    return {
        hover: await provider.provideHover(document, position),
        definition: await provider.provideDefinition(document, position),
    };
}

describe('named CSS module imports', () => {
    it.each([
        [
            'mixed default access',
            "import styles, {inMedia} from './styles/regular.css';\nstyles.sin|gle",
        ],
        [
            'mixed bracket access',
            "import styles, {inMedia} from './styles/regular.css';\nstyles['sin|gle']",
        ],
        ['shorthand object property', `${namedImport}\nconst obj = {la|bel}`],
        ['ternary expression', `${namedImport}\ncondition ? la|bel : null`],
        [
            'named import',
            "import {single} from './styles/regular.css';\nsin|gle",
        ],
        ['aliased import', `${namedImport}\n<div className={la|bel} />`],
        [
            'multiline import',
            "import {\n single as label,\n} from './styles/regular.css';\nla|bel",
        ],
        ['array literal', `${namedImport}\nclsx([la|bel])`],
        ['computed object key', `${namedImport}\nclsx({[la|bel]: active})`],
        [
            'comment inside import',
            "import { /* comment */ single as label } from './styles/regular.css';\nla|bel",
        ],
        [
            'mixed default and named import',
            "import styles, {single as label} from './styles/regular.css';\nla|bel",
        ],
    ])('resolves %s', async (_, source) => {
        const {hover, definition} = await resolve(source);

        expect(hover?.contents).toEqual({
            language: 'css',
            value: '.single {\n  color: red;\n}',
        });
        expect(definition).toEqual({
            uri: styleUri,
            range: {
                start: {line: 0, character: 1},
                end: {line: 0, character: 1},
            },
        });
    });

    it.each([
        [
            'shadowed block variable',
            `${namedImport}\n{ const label = 1; la|bel; }`,
        ],
        [
            'type-only import',
            "import type {single as label} from './styles/regular.css';\nla|bel",
        ],
        ['JSX attribute', `${namedImport}\n<div la|bel="not a class"/>`],
        ['unrelated property', `${namedImport}\nother.la|bel`],
        ['string literal', `${namedImport}\nconst x = "la|bel";`],
        ['comment', `${namedImport}\n// la|bel`],
        ['object key', `${namedImport}\nconst x = {la|bel: 1};`],
        [
            'shadowed binding',
            `${namedImport}\nfunction f(label) { return la|bel; }`,
        ],
        ['commented-out import', `/*\n${namedImport}\n*/\nla|bel`],
        ['different identifier', `${namedImport}\nla|bel2`],
        [
            'unknown class',
            "import {missing} from './styles/regular.css';\nmis|sing",
        ],
    ])('ignores %s', async (_, source) => {
        const {hover, definition} = await resolve(source);

        expect(hover).toBeNull();
        expect(definition).toBeNull();
    });

    it('rechecks bindings after an edit to the same document', async () => {
        const source = `${namedImport}\nlabel`;
        const doc = TextDocument.create(
            pathToFileURL(path.join(__dirname, 'test.ts')).href,
            'typescript',
            1,
            source,
        );
        const provider = new CSSModulesDefinitionProvider(false);
        const cursor = doc.positionAt(source.length - 1);
        expect(await provider.provideHover(doc, cursor)).not.toBeNull();
        TextDocument.update(
            doc,
            [{text: source.replace('as label', 'as other')}],
            2,
        );
        expect(await provider.provideHover(doc, cursor)).toBeNull();
    });

    it('jumps to the class from the import specifier', async () => {
        const {definition} = await resolve(
            "import {inMedia as me|dia} from './styles/regular.css';",
        );

        expect(definition).toEqual({
            uri: styleUri,
            range: {
                start: {line: 29, character: 5},
                end: {line: 29, character: 5},
            },
        });
    });
});
