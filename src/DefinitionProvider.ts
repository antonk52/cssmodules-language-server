import path from 'path';
import {pathToFileURL} from 'url';
import {
    type Hover,
    Location,
    Position,
    Range,
} from 'vscode-languageserver-protocol';
import type {TextDocument} from 'vscode-languageserver-textdocument';
import type * as lsp from 'vscode-languageserver/node';
import {textDocuments} from './textDocuments';
import {
    type CamelCaseValues,
    type Classname,
    filePathToClassnameDict,
    findClassReference,
    genImportRegExp,
    getCurrentDirFromUri,
    getEOL,
    getPosition,
    getTransformer,
    isImportLineMatch,
    stringifyClassname,
} from './utils';

export class CSSModulesDefinitionProvider {
    _camelCaseConfig: CamelCaseValues;

    constructor(camelCaseConfig: CamelCaseValues) {
        this._camelCaseConfig = camelCaseConfig;
    }

    updateSettings(camelCaseConfig: CamelCaseValues): void {
        this._camelCaseConfig = camelCaseConfig;
    }

    definition = async (params: lsp.DefinitionParams) => {
        const textdocument = textDocuments.get(params.textDocument.uri);
        if (textdocument === undefined) {
            return [];
        }

        return this.provideDefinition(textdocument, params.position);
    };

    hover = async (params: lsp.HoverParams) => {
        const textdocument = textDocuments.get(params.textDocument.uri);
        if (textdocument === undefined) {
            return null;
        }

        return this.provideHover(textdocument, params.position);
    };

    async provideHover(
        textdocument: TextDocument,
        position: Position,
    ): Promise<null | Hover> {
        const fileContent = textdocument.getText();
        const EOL = getEOL(fileContent);
        const lines = fileContent.split(EOL);
        const currentLine = lines[position.line];

        if (typeof currentLine !== 'string') {
            return null;
        }
        const currentDir = getCurrentDirFromUri(textdocument.uri);

        const reference = findClassReference(
            textdocument,
            currentLine,
            position,
            currentDir,
        );
        if (!reference) {
            return null;
        }
        const {importPath, field} = reference;

        const dict = await filePathToClassnameDict(
            importPath,
            getTransformer(this._camelCaseConfig),
        );

        const node: undefined | Classname = dict[`.${field}`];

        if (!node) return null;

        return {
            contents: {
                language: 'css',
                value: stringifyClassname(
                    field,
                    node.declarations,
                    node.comments,
                    EOL,
                ),
            },
        };
    }

    async provideDefinition(
        textdocument: TextDocument,
        position: Position,
    ): Promise<Location | null> {
        const fileContent = textdocument.getText();
        const lines = fileContent.split(getEOL(fileContent));
        const currentLine = lines[position.line];

        if (typeof currentLine !== 'string') {
            return null;
        }
        const currentDir = getCurrentDirFromUri(textdocument.uri);

        const reference = findClassReference(
            textdocument,
            currentLine,
            position,
            currentDir,
        );
        const matches = genImportRegExp('(\\S+)').exec(currentLine);
        if (
            !reference &&
            matches &&
            isImportLineMatch(currentLine, matches, position.character)
        ) {
            const filePath: string = path.resolve(currentDir, matches[2]);
            const targetRange: Range = Range.create(
                Position.create(0, 0),
                Position.create(0, 0),
            );
            return Location.create(pathToFileURL(filePath).href, targetRange);
        }

        if (!reference) {
            return null;
        }
        const {importPath, field} = reference;

        const targetPosition = await getPosition(
            importPath,
            field,
            this._camelCaseConfig,
        );

        if (targetPosition === null) {
            return null;
        }
        const targetRange: Range = {
            start: targetPosition,
            end: targetPosition,
        };
        return Location.create(pathToFileURL(importPath).href, targetRange);
    }
}
