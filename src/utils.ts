import fs from 'fs';
import path from 'path';
import url from 'url';
import _camelCase from 'lodash.camelcase';
import {Position} from 'vscode-languageserver-protocol';
import type {DocumentUri} from 'vscode-languageserver-textdocument';

import postcss from 'postcss';
import type {Comment, Node, Parser, ProcessOptions} from 'postcss';

import {resolveAliasedImport} from './utils/resolveAliasedImport';

export function getCurrentDirFromUri(uri: DocumentUri) {
    const filePath = url.fileURLToPath(uri);
    return path.dirname(filePath);
}

export type CamelCaseValues = false | true | 'dashes';

export function genImportRegExp(importName: string): RegExp {
    const file = '(.+\\.(styl|sass|scss|less|css))';
    const fromOrRequire = '(?:from\\s+|=\\s+require(?:<any>)?\\()';
    const requireEndOptional = '\\)?';
    const pattern = `\\b${importName}\\s+${fromOrRequire}["']${file}["']${requireEndOptional}`;

    return new RegExp(pattern);
}

function isRelativeFilePath(str: string): boolean {
    return str.startsWith('../') || str.startsWith('./');
}

/**
 * Returns absolute file path to a file where css modules is from or an empty string
 *
 * @example "/users/foo/path/to/project/styles/foo.css"
 */
export function findImportPath(
    fileContent: string,
    importName: string,
    directoryPath: string,
): string {
    const re = genImportRegExp(importName);
    const results = re.exec(fileContent);

    if (results == null) {
        return '';
    }

    return resolveStylePath(results[1], directoryPath);
}

function resolveStylePath(rawImportedFrom: string, directoryPath: string) {
    // "./style.modules.css" or "../../style.modules.css"
    if (isRelativeFilePath(rawImportedFrom)) {
        return path.resolve(directoryPath, rawImportedFrom);
    }

    return (
        resolveAliasedImport({
            importFilepath: rawImportedFrom,
            location: directoryPath,
        }) ?? ''
    );
}

export function findClassReference(
    fileContent: string,
    line: string,
    position: Position,
    directory: string,
): {importPath: string; field: string} | null {
    const words = getWords(line, position);
    if (words) {
        const [obj, field] = words;
        const importPath = findImportPath(fileContent, obj, directory);
        return importPath ? {importPath, field} : null;
    }

    // A named import is used directly, without a styles. prefix.
    const before = line.slice(0, position.character);
    const after = line.slice(position.character);
    const prefix = before.match(/[\w$]*$/)?.[0] ?? '';
    const name = prefix + (after.match(/^[\w$]*/)?.[0] ?? '');
    if (!name || before[before.length - prefix.length - 1] === '.') {
        return null;
    }

    const imports =
        /^[ \t]*import\s*(?:[\w$]+\s*,\s*)?\{([^{}]*)\}\s*from\s*['"]([^'"\r\n]+\.(?:styl|sass|scss|less|css))['"]/gm;
    let match: RegExpExecArray | null;
    while ((match = imports.exec(fileContent)) !== null) {
        for (const entry of match[1].split(',')) {
            const [field, local = field] = entry.trim().split(/\s+as\s+/);
            if (local === name) {
                const importPath = resolveStylePath(match[2], directory);
                return importPath ? {importPath, field} : null;
            }
        }
    }
    return null;
}

export type StringTransformer = (str: string) => string;
export function getTransformer(
    camelCaseConfig: CamelCaseValues,
): StringTransformer {
    switch (camelCaseConfig) {
        case true:
            /**
             * _camelCase will remove the dots in the string though if the
             * classname starts with a dot we want to preserve it
             */
            return input =>
                `${input.charAt(0) === '.' ? '.' : ''}${_camelCase(input)}`;
        case 'dashes':
            /**
             * only replaces `-` that are followed by letters
             *
             * `.foo__bar--baz` -> `.foo__barBaz`
             */
            return str =>
                str.replace(/-+(\w)/g, (_, firstLetter) =>
                    firstLetter.toUpperCase(),
                );
        default:
            return x => x;
    }
}

export function isImportLineMatch(
    line: string,
    matches: RegExpExecArray,
    current: number,
): boolean {
    if (matches === null) {
        return false;
    }

    const start1 = line.indexOf(matches[1]) + 1;
    const start2 = line.indexOf(matches[2]) + 1;

    // check current character is between match words
    return (
        (current > start2 && current < start2 + matches[2].length) ||
        (current > start1 && current < start1 + matches[1].length)
    );
}

/**
 * Finds the position of the className in filePath
 */
export async function getPosition(
    filePath: string,
    className: string,
    camelCaseConfig: CamelCaseValues,
): Promise<Position | null> {
    const classDict = await filePathToClassnameDict(
        filePath,
        getTransformer(camelCaseConfig),
    );
    const target = classDict[`.${className}`];

    return target
        ? Position.create(target.position.line - 1, target.position.column)
        : null;
}

export function getWords(
    line: string,
    position: Position,
): [string, string] | null {
    const headText = line.slice(0, position.character);
    const startIndex = headText.search(/[a-z0-9\._]*$/i);
    // not found or not clicking object field
    if (startIndex === -1 || headText.slice(startIndex).indexOf('.') === -1) {
        // check if this is a subscript expression instead
        const startIndex = headText.search(/[a-z0-9"'_\[\-]*$/i);
        if (
            startIndex === -1 ||
            headText.slice(startIndex).indexOf('[') === -1
        ) {
            return null;
        }

        const match = /^([a-z0-9_\-\['"]*)/i.exec(line.slice(startIndex));
        if (match === null) {
            return null;
        }

        const [styles, className] = match[1].split('[');

        // remove wrapping quotes around class name (both `'` or `"`)
        const unwrappedName = className.substring(1, className.length - 1);

        return [styles, unwrappedName] as [string, string];
    }

    const match = /^([a-z0-9\._]*)/i.exec(line.slice(startIndex));
    if (match === null) {
        return null;
    }

    return match[1].split('.') as [string, string];
}

type ClassnamePostion = {
    line: number;
    column: number;
};

export type Classname = {
    position: ClassnamePostion;
    declarations: string[];
    comments: string[];
};

type ClassnameDict = Record<string, Classname>;

export const log = (...args: unknown[]) => {
    const timestamp = new Date().toLocaleTimeString('en-GB', {hour12: false});
    const msg = args
        .map(x =>
            typeof x === 'object' ? `\n${JSON.stringify(x, null, 2)}` : x,
        )
        .join('\n\t');

    fs.appendFileSync('/tmp/log-cssmodules', `\n[${timestamp}] ${msg}\n`);
};

const sanitizeSelector = (selector: string) =>
    selector
        .replace(/\\n|\\t/g, '')
        .replace(/\s+/, ' ')
        .trim();

type LazyLoadPostcssParser = () => Parser;

const PostcssInst = postcss([]);

const concatSelectors = (
    parentSelectors: string[],
    nodeSelectors: string[],
): string[] => {
    // if parent is AtRule
    if (parentSelectors.length === 0) return nodeSelectors;

    return ([] as string[]).concat(
        ...parentSelectors.map(ps =>
            nodeSelectors.map(
                /**
                 * No need to replace for children separated by spaces
                 *
                 * .parent {
                 *      color: red;
                 *
                 *      & .child {
                 *      ^^^^^^^^ no need to do the replace here,
                 *               since no new classnames are created
                 *          color: pink;
                 *      }
                 * }
                 */
                s => (/&[a-z0-1-_]/i.test(s) ? s.replace('&', ps) : s),
            ),
        ),
    );
};

function getParentRule(node: Node): undefined | Node {
    const {parent} = node;
    if (!parent) return undefined;
    if (parent.type === 'rule') return parent;

    return getParentRule(parent);
}

const AT_RULES_WITH_SELECTORS = new Set([
    'container',
    'document',
    'layer',
    'media',
    'scope',
    'starting-style',
    'supports',
]);

/**
 * input `'./path/to/styles.css'`
 *
 * output
 *
 * ```js
 * {
 *     '.foo': {
 *         declarations: [],
 *         position: {
 *             line: 10,
 *             column: 5,
 *         },
 *     },
 *     '.bar': {
 *         declarations: ['width: 52px'],
 *         position: {
 *             line: 22,
 *             column: 1,
 *         }
 *     }
 * }
 * ```
 */
export async function filePathToClassnameDict(
    filepath: string,
    classnameTransformer: StringTransformer,
): Promise<ClassnameDict> {
    const content = fs.readFileSync(filepath, {encoding: 'utf8'});
    const EOL = getEOL(content);
    const {ext} = path.parse(filepath);

    /**
     * only load the parses once they are needed
     */
    const parsers: Record<string, undefined | LazyLoadPostcssParser> = {
        '.less': () => require('postcss-less'),
        '.scss': () => require('postcss-scss'),
        '.sass': () => require('postcss-sass'),
    };

    const getParser = parsers[ext];

    /**
     * Postcss does not expose this option though typescript types
     * This is why we are doing this naughty thingy
     */
    const hiddenOption = {hideNothingWarning: true} as Record<never, never>;
    const postcssOptions: ProcessOptions = {
        map: false,
        from: filepath,
        ...hiddenOption,
        ...(typeof getParser === 'function' ? {parser: getParser()} : {}),
    };

    const ast = await PostcssInst.process(content, postcssOptions);
    // TODO: root.walkRules and for each rule gather info about parents
    const dict: ClassnameDict = {};

    const visitedNodes = new Map<Node, {selectors: string[]}>([]);
    const stack = [...ast.root.nodes];
    let commentStack: Comment[] = [];

    while (stack.length) {
        const node = stack.shift();
        if (node === undefined) continue;
        if (node.type === 'comment') {
            commentStack.push(node);
            continue;
        }
        if (node.type === 'atrule') {
            if (
                AT_RULES_WITH_SELECTORS.has(node.name.toLowerCase()) &&
                node.nodes
            ) {
                stack.unshift(...node.nodes);
            }
            commentStack = [];
            continue;
        }
        if (node.type !== 'rule') continue;

        const selectors = node.selector.split(',').map(sanitizeSelector);

        selectors.forEach(sels => {
            const classNameRe = /\.([-0-9a-z_\p{Emoji_Presentation}])+/giu;
            if (node.parent === ast.root) {
                const match = sels.match(classNameRe);
                match?.forEach(name => {
                    if (name in dict) return;

                    if (node.source === undefined) return;

                    const column = node.source.start?.column || 0;
                    const line = node.source.start?.line || 0;

                    const diff = node.selector.indexOf(name);
                    const diffStr = node.selector.slice(0, diff);
                    const lines = diffStr.split(EOL);
                    const lastLine = lines[lines.length - 1];

                    dict[classnameTransformer(name)] = {
                        declarations: node.nodes.reduce<string[]>((acc, x) => {
                            if (x.type === 'decl') {
                                acc.push(`${x.prop}: ${x.value};`);
                            }
                            return acc;
                        }, []),
                        position: {
                            column: column + lastLine.length,
                            line: line + lines.length - 1,
                        },
                        comments: commentStack.map(x => x.text),
                    };
                    commentStack = [];
                });

                visitedNodes.set(node, {selectors});
            } else {
                if (node.parent === undefined) return;

                const parent = getParentRule(node);
                const knownParent = parent && visitedNodes.get(parent);

                const finishedSelectors: string[] = knownParent
                    ? concatSelectors(knownParent.selectors, selectors)
                    : selectors;

                const finishedSelectorsAndClassNames = finishedSelectors.map(
                    finsihedSel => finsihedSel.match(classNameRe),
                );

                finishedSelectorsAndClassNames.forEach(fscl =>
                    fscl?.forEach(classname => {
                        if (classname in dict) return;
                        if (node.source === undefined) return;

                        const column = node.source.start?.column || 0;
                        const line = node.source.start?.line || 0;

                        // TODO: refine location to specific line by the classname's last characters
                        dict[classnameTransformer(classname)] = {
                            declarations: node.nodes.reduce<string[]>(
                                (acc, x) => {
                                    if (x.type === 'decl') {
                                        acc.push(`${x.prop}: ${x.value};`);
                                    }
                                    return acc;
                                },
                                [],
                            ),
                            position: {
                                column: column,
                                line: line,
                            },
                            comments: commentStack.map(x => x.text),
                        };
                        commentStack = [];
                    }),
                );

                visitedNodes.set(node, {selectors: finishedSelectors});
            }
        });

        stack.push(...node.nodes);
    }

    return dict;
}

/**
 * Get all classnames from the file contents
 */
export async function getAllClassNames(
    filePath: string,
    keyword: string,
    classnameTransformer: StringTransformer,
): Promise<string[]> {
    const classes = await filePathToClassnameDict(
        filePath,
        classnameTransformer,
    );
    const classList = Object.keys(classes).map(x => x.slice(1));

    return keyword !== ''
        ? classList.filter(item => item.includes(keyword))
        : classList;
}

export function stringifyClassname(
    classname: string,
    declarations: string[],
    comments: string[],
    EOL: string,
): string {
    const commentString = comments.length
        ? comments
              .map(x => {
                  const lines = x.split(EOL);
                  if (lines.length < 2) {
                      return `/*${x} */`;
                  }
                  return [
                      `/*${lines[0]}`,
                      ...lines.slice(1).map(y => ` ${y.trimStart()}`),
                      ' */',
                  ].join(EOL);
              })
              .join(EOL) + EOL
        : '';
    return (
        commentString +
        [
            `.${classname} {${declarations.length ? '' : '}'}`,
            ...declarations.map(x => `  ${x}`),
            ...(declarations.length ? ['}'] : []),
        ].join(EOL)
    );
}

// https://github.com/wkillerud/some-sass/blob/main/vscode-extension/src/utils/string.ts
export function getEOL(text: string): string {
    for (let i = 0; i < text.length; i++) {
        const ch = text.charAt(i);
        if (ch === '\r') {
            if (i + 1 < text.length && text.charAt(i + 1) === '\n') {
                return '\r\n';
            }
            return '\r';
        }
        if (ch === '\n') {
            return '\n';
        }
    }
    return '\n';
}
