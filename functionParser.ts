/**
 * Parses source code files and extracts function/method definitions
 * with their names, bodies, parameters, and metadata.
 */

export interface ParsedFunction {
    /** Function/method name */
    name: string;
    /** Full function body including signature */
    body: string;
    /** Just the parameters string */
    params: string;
    /** Return type if available */
    returnType: string;
    /** Source file path */
    filePath: string;
    /** Repository name */
    repo: string;
    /** Programming language */
    language: string;
    /** Line number where function starts */
    lineNumber: number;
    /** Class name if it's a method */
    className?: string;
    /** JSDoc/docstring if available */
    docstring?: string;
    /** Semantic description for embedding: "functionName: does X with params Y" */
    semanticText: string;
}

export class FunctionParser {

    /**
     * Parse a file and extract all functions/methods.
     */
    parseFile(content: string, filePath: string, repo: string, language: string): ParsedFunction[] {
        switch (language) {
            case 'javascript':
            case 'typescript':
                return this.parseJavaScriptOrTypeScript(content, filePath, repo, language);
            case 'python':
                return this.parsePython(content, filePath, repo);
            case 'java':
            case 'kotlin':
                return this.parseJavaLike(content, filePath, repo, language);
            case 'go':
                return this.parseGo(content, filePath, repo);
            case 'rust':
                return this.parseRust(content, filePath, repo);
            case 'csharp':
                return this.parseCSharp(content, filePath, repo);
            case 'ruby':
                return this.parseRuby(content, filePath, repo);
            case 'php':
                return this.parsePHP(content, filePath, repo);
            default:
                // Generic fallback: try JS-like parsing
                return this.parseJavaScriptOrTypeScript(content, filePath, repo, language);
        }
    }

    /**
     * Creates a semantic description of a function for better embedding matching.
     * Example: "callAccountsApi: calls accounts API with accountId parameter, returns Promise"
     */
    private buildSemanticText(func: Omit<ParsedFunction, 'semanticText'>): string {
        const parts: string[] = [];

        // Split camelCase/PascalCase/snake_case name into words
        const nameWords = func.name
            .replace(/([A-Z])/g, ' $1')
            .replace(/_/g, ' ')
            .toLowerCase()
            .trim();

        parts.push(`${func.name}: ${nameWords}`);

        if (func.params) {
            parts.push(`parameters: ${func.params}`);
        }

        if (func.returnType) {
            parts.push(`returns: ${func.returnType}`);
        }

        if (func.className) {
            parts.push(`method of ${func.className}`);
        }

        if (func.docstring) {
            // Include first line of docstring
            const firstLine = func.docstring.split('\n')[0].replace(/[/*#\s]+/g, ' ').trim();
            if (firstLine.length > 5) {
                parts.push(firstLine);
            }
        }

        // Include key tokens from the function body (variable names, API calls, etc.)
        const bodyTokens = this.extractBodyKeywords(func.body);
        if (bodyTokens.length > 0) {
            parts.push(`uses: ${bodyTokens.join(', ')}`);
        }

        return parts.join('. ');
    }

    /**
     * Extracts meaningful keywords from function body for better semantic matching.
     */
    private extractBodyKeywords(body: string): string[] {
        const keywords: Set<string> = new Set();

        // Extract string literals (API endpoints, URLs, etc.)
        const stringMatches = body.match(/['"`]([^'"`]{3,50})['"`]/g);
        if (stringMatches) {
            for (const match of stringMatches.slice(0, 5)) {
                const cleaned = match.replace(/['"`]/g, '');
                if (cleaned.includes('/') || cleaned.includes('api') || cleaned.includes('http')) {
                    keywords.add(cleaned);
                }
            }
        }

        // Extract method calls like .fetch(), .get(), .post()
        const methodCalls = body.match(/\.\w+\(/g);
        if (methodCalls) {
            for (const call of methodCalls.slice(0, 8)) {
                const method = call.replace(/[.()]/g, '');
                if (method.length > 2 && !['then', 'catch', 'map', 'filter', 'log'].includes(method)) {
                    keywords.add(method);
                }
            }
        }

        return Array.from(keywords).slice(0, 10);
    }

    /**
     * Extracts the body of a brace-delimited function starting from a given position.
     */
    private extractBraceBody(content: string, startIndex: number): string {
        let depth = 0;
        let foundOpen = false;
        let endIndex = startIndex;

        for (let i = startIndex; i < content.length && i < startIndex + 10000; i++) {
            if (content[i] === '{') {
                depth++;
                foundOpen = true;
            } else if (content[i] === '}') {
                depth--;
                if (foundOpen && depth === 0) {
                    endIndex = i + 1;
                    break;
                }
            }
        }

        return content.substring(startIndex, endIndex);
    }

    /**
     * Extracts leading comment/docstring before a function.
     */
    private extractDocstring(content: string, funcStartIndex: number): string | undefined {
        const beforeFunc = content.substring(Math.max(0, funcStartIndex - 500), funcStartIndex);
        const lines = beforeFunc.split('\n').reverse();

        const docLines: string[] = [];
        let inDoc = false;

        for (const line of lines) {
            const trimmed = line.trim();
            if (!inDoc && trimmed === '') { continue; }
            if (trimmed.startsWith('*/')) { inDoc = true; docLines.push(trimmed); continue; }
            if (inDoc) {
                docLines.push(trimmed);
                if (trimmed.startsWith('/**') || trimmed.startsWith('/*')) { break; }
            }
            if (trimmed.startsWith('//') || trimmed.startsWith('#')) {
                docLines.push(trimmed);
            } else if (!inDoc) {
                break;
            }
        }

        if (docLines.length > 0) {
            return docLines.reverse().join('\n');
        }
        return undefined;
    }

    // ─── JavaScript / TypeScript ────────────────────────────────────────

    private parseJavaScriptOrTypeScript(content: string, filePath: string, repo: string, language: string): ParsedFunction[] {
        const functions: ParsedFunction[] = [];
        const lines = content.split('\n');

        // Patterns to match:
        // 1. function declarations: function name(params) { ... }
        // 2. arrow functions: const name = (params) => { ... }
        // 3. method definitions: name(params) { ... } (inside class)
        // 4. export function name(params) { ... }
        // 5. async variants of all above

        const patterns = [
            // Standard function declaration
            /(?:export\s+)?(?:async\s+)?function\s+(\w+)\s*(?:<[^>]*>)?\s*\(([^)]*)\)(?:\s*:\s*([^\s{]+))?\s*\{/g,
            // Arrow function assigned to const/let/var
            /(?:export\s+)?(?:const|let|var)\s+(\w+)\s*(?::\s*[^=]+)?\s*=\s*(?:async\s+)?(?:\([^)]*\)|(\w+))\s*(?::\s*([^\s=>]+))?\s*=>\s*[\{(]/g,
            // Class method
            /(?:(?:public|private|protected|static|async|get|set)\s+)*(\w+)\s*(?:<[^>]*>)?\s*\(([^)]*)\)(?:\s*:\s*([^\s{]+))?\s*\{/g,
        ];

        // Track current class for methods
        let currentClass: string | undefined;
        for (let i = 0; i < lines.length; i++) {
            const classMatch = lines[i].match(/class\s+(\w+)/);
            if (classMatch) {
                currentClass = classMatch[1];
            }
        }

        // Use a combined regex approach
        const funcRegex = /(?:export\s+)?(?:async\s+)?function\s+(\w+)\s*(?:<[^>]*>)?\s*\(([^)]*)\)(?:\s*:\s*([^\s{]+))?\s*\{/g;
        const arrowRegex = /(?:export\s+)?(?:const|let|var)\s+(\w+)\s*(?::\s*[^=]+)?\s*=\s*(?:async\s+)?\(([^)]*)\)\s*(?::\s*([^\s=>]+))?\s*=>/g;
        const methodRegex = /^\s+(?:(?:public|private|protected|static|async)\s+)*(\w+)\s*\(([^)]*)\)(?:\s*:\s*([^\s{]+))?\s*\{/gm;

        // Extract standard functions
        let match;
        while ((match = funcRegex.exec(content)) !== null) {
            const name = match[1];
            if (this.isCommonKeyword(name)) { continue; }

            const lineNumber = content.substring(0, match.index).split('\n').length;
            const body = this.extractBraceBody(content, match.index);
            const docstring = this.extractDocstring(content, match.index);

            const func: Omit<ParsedFunction, 'semanticText'> = {
                name,
                body: body.substring(0, 2000), // Cap body size
                params: match[2]?.trim() || '',
                returnType: match[3]?.trim() || '',
                filePath,
                repo,
                language,
                lineNumber,
                docstring
            };

            functions.push({ ...func, semanticText: this.buildSemanticText(func) });
        }

        // Extract arrow functions
        while ((match = arrowRegex.exec(content)) !== null) {
            const name = match[1];
            if (this.isCommonKeyword(name)) { continue; }

            const lineNumber = content.substring(0, match.index).split('\n').length;
            const afterArrow = content.substring(match.index);
            const body = afterArrow.substring(0, Math.min(2000, afterArrow.indexOf('\n\n') > 0 ? afterArrow.indexOf('\n\n') + 1 : 2000));
            const docstring = this.extractDocstring(content, match.index);

            const func: Omit<ParsedFunction, 'semanticText'> = {
                name,
                body: body.substring(0, 2000),
                params: match[2]?.trim() || '',
                returnType: match[3]?.trim() || '',
                filePath,
                repo,
                language,
                lineNumber,
                docstring
            };

            functions.push({ ...func, semanticText: this.buildSemanticText(func) });
        }

        // Extract class methods
        while ((match = methodRegex.exec(content)) !== null) {
            const name = match[1];
            if (this.isCommonKeyword(name) || name === 'constructor') { continue; }

            const lineNumber = content.substring(0, match.index).split('\n').length;
            const body = this.extractBraceBody(content, match.index);
            const docstring = this.extractDocstring(content, match.index);

            const func: Omit<ParsedFunction, 'semanticText'> = {
                name,
                body: body.substring(0, 2000),
                params: match[2]?.trim() || '',
                returnType: match[3]?.trim() || '',
                filePath,
                repo,
                language,
                lineNumber,
                className: currentClass,
                docstring
            };

            functions.push({ ...func, semanticText: this.buildSemanticText(func) });
        }

        // Deduplicate by name + line number
        return this.dedup(functions);
    }

    // ─── Python ─────────────────────────────────────────────────────────

    private parsePython(content: string, filePath: string, repo: string): ParsedFunction[] {
        const functions: ParsedFunction[] = [];
        const funcRegex = /^(\s*)(?:async\s+)?def\s+(\w+)\s*\(([^)]*)\)(?:\s*->\s*(\S+))?\s*:/gm;

        let match;
        while ((match = funcRegex.exec(content)) !== null) {
            const indent = match[1].length;
            const name = match[2];
            if (name.startsWith('__') && name.endsWith('__')) { continue; } // Skip dunders

            const lineNumber = content.substring(0, match.index).split('\n').length;

            // Extract Python function body (indentation-based)
            const afterDef = content.substring(match.index);
            const bodyLines: string[] = [afterDef.split('\n')[0]];
            const allLines = afterDef.split('\n').slice(1);

            for (const line of allLines) {
                if (line.trim() === '') {
                    bodyLines.push(line);
                    continue;
                }
                const lineIndent = line.match(/^(\s*)/)?.[1]?.length || 0;
                if (lineIndent > indent) {
                    bodyLines.push(line);
                } else {
                    break;
                }
            }

            const body = bodyLines.join('\n').substring(0, 2000);

            // Extract docstring
            const docstringMatch = body.match(/^\s*(?:def[^:]+:\s*\n\s*)("""[\s\S]*?"""|'''[\s\S]*?''')/);
            const docstring = docstringMatch?.[1]?.replace(/"""|'''/g, '').trim();

            // Check if it's a method (indented under a class)
            let className: string | undefined;
            const beforeFunc = content.substring(Math.max(0, match.index - 500), match.index);
            const classMatch = beforeFunc.match(/class\s+(\w+)[^:]*:\s*$/m);
            if (classMatch && indent > 0) {
                className = classMatch[1];
            }

            const func: Omit<ParsedFunction, 'semanticText'> = {
                name,
                body,
                params: match[3]?.replace(/self,?\s*/, '').trim() || '',
                returnType: match[4]?.trim() || '',
                filePath,
                repo,
                language: 'python',
                lineNumber,
                className,
                docstring
            };

            functions.push({ ...func, semanticText: this.buildSemanticText(func) });
        }

        return functions;
    }

    // ─── Java-like (Java, Kotlin) ───────────────────────────────────────

    private parseJavaLike(content: string, filePath: string, repo: string, language: string): ParsedFunction[] {
        const functions: ParsedFunction[] = [];

        // Match Java/Kotlin method declarations
        const methodRegex = /(?:(?:public|private|protected|static|final|abstract|synchronized|native|override|open|suspend)\s+)*(?:<[^>]*>\s+)?(\w+(?:<[^>]*>)?)\s+(\w+)\s*\(([^)]*)\)\s*(?:throws\s+[\w,\s]+)?\s*\{/g;

        let match;
        while ((match = methodRegex.exec(content)) !== null) {
            const returnType = match[1];
            const name = match[2];
            if (this.isCommonKeyword(name) || name === 'if' || name === 'for' || name === 'while') { continue; }

            const lineNumber = content.substring(0, match.index).split('\n').length;
            const body = this.extractBraceBody(content, match.index);
            const docstring = this.extractDocstring(content, match.index);

            // Find class name
            let className: string | undefined;
            const beforeFunc = content.substring(0, match.index);
            const classMatch = beforeFunc.match(/class\s+(\w+)/g);
            if (classMatch) {
                className = classMatch[classMatch.length - 1].replace('class ', '');
            }

            const func: Omit<ParsedFunction, 'semanticText'> = {
                name,
                body: body.substring(0, 2000),
                params: match[3]?.trim() || '',
                returnType: returnType || '',
                filePath,
                repo,
                language,
                lineNumber,
                className,
                docstring
            };

            functions.push({ ...func, semanticText: this.buildSemanticText(func) });
        }

        return functions;
    }

    // ─── Go ─────────────────────────────────────────────────────────────

    private parseGo(content: string, filePath: string, repo: string): ParsedFunction[] {
        const functions: ParsedFunction[] = [];
        const funcRegex = /func\s+(?:\(\w+\s+\*?(\w+)\)\s+)?(\w+)\s*\(([^)]*)\)\s*(?:\(([^)]*)\)|(\w+))?\s*\{/g;

        let match;
        while ((match = funcRegex.exec(content)) !== null) {
            const receiver = match[1]; // struct receiver (method)
            const name = match[2];
            if (name === 'init' || name === 'main') { continue; }

            const lineNumber = content.substring(0, match.index).split('\n').length;
            const body = this.extractBraceBody(content, match.index);
            const docstring = this.extractDocstring(content, match.index);

            const func: Omit<ParsedFunction, 'semanticText'> = {
                name,
                body: body.substring(0, 2000),
                params: match[3]?.trim() || '',
                returnType: match[4] || match[5] || '',
                filePath,
                repo,
                language: 'go',
                lineNumber,
                className: receiver,
                docstring
            };

            functions.push({ ...func, semanticText: this.buildSemanticText(func) });
        }

        return functions;
    }

    // ─── Rust ───────────────────────────────────────────────────────────

    private parseRust(content: string, filePath: string, repo: string): ParsedFunction[] {
        const functions: ParsedFunction[] = [];
        const funcRegex = /(?:pub\s+)?(?:async\s+)?fn\s+(\w+)\s*(?:<[^>]*>)?\s*\(([^)]*)\)\s*(?:->\s*([^\s{]+))?\s*(?:where[^{]*)?\s*\{/g;

        let match;
        while ((match = funcRegex.exec(content)) !== null) {
            const name = match[1];
            const lineNumber = content.substring(0, match.index).split('\n').length;
            const body = this.extractBraceBody(content, match.index);
            const docstring = this.extractDocstring(content, match.index);

            const func: Omit<ParsedFunction, 'semanticText'> = {
                name,
                body: body.substring(0, 2000),
                params: match[2]?.replace(/&self,?\s*/, '').trim() || '',
                returnType: match[3]?.trim() || '',
                filePath,
                repo,
                language: 'rust',
                lineNumber,
                docstring
            };

            functions.push({ ...func, semanticText: this.buildSemanticText(func) });
        }

        return functions;
    }

    // ─── C# ─────────────────────────────────────────────────────────────

    private parseCSharp(content: string, filePath: string, repo: string): ParsedFunction[] {
        // C# is similar to Java
        return this.parseJavaLike(content, filePath, repo, 'csharp');
    }

    // ─── Ruby ───────────────────────────────────────────────────────────

    private parseRuby(content: string, filePath: string, repo: string): ParsedFunction[] {
        const functions: ParsedFunction[] = [];
        const funcRegex = /def\s+(?:self\.)?(\w+[?!]?)\s*(?:\(([^)]*)\))?/g;

        let match;
        while ((match = funcRegex.exec(content)) !== null) {
            const name = match[1];
            if (name === 'initialize') { continue; }

            const lineNumber = content.substring(0, match.index).split('\n').length;

            // Extract body until matching 'end'
            const afterDef = content.substring(match.index);
            const endMatch = afterDef.match(/^[\s\S]*?\n(\s*)end\b/);
            const body = endMatch ? afterDef.substring(0, endMatch.index! + endMatch[0].length) : afterDef.substring(0, 1000);

            const func: Omit<ParsedFunction, 'semanticText'> = {
                name,
                body: body.substring(0, 2000),
                params: match[2]?.trim() || '',
                returnType: '',
                filePath,
                repo,
                language: 'ruby',
                lineNumber,
            };

            functions.push({ ...func, semanticText: this.buildSemanticText(func) });
        }

        return functions;
    }

    // ─── PHP ────────────────────────────────────────────────────────────

    private parsePHP(content: string, filePath: string, repo: string): ParsedFunction[] {
        const functions: ParsedFunction[] = [];
        const funcRegex = /(?:(?:public|private|protected|static)\s+)*function\s+(\w+)\s*\(([^)]*)\)(?:\s*:\s*(\w+))?\s*\{/g;

        let match;
        while ((match = funcRegex.exec(content)) !== null) {
            const name = match[1];
            if (name === '__construct' || name === '__destruct') { continue; }

            const lineNumber = content.substring(0, match.index).split('\n').length;
            const body = this.extractBraceBody(content, match.index);

            const func: Omit<ParsedFunction, 'semanticText'> = {
                name,
                body: body.substring(0, 2000),
                params: match[2]?.trim() || '',
                returnType: match[3]?.trim() || '',
                filePath,
                repo,
                language: 'php',
                lineNumber,
            };

            functions.push({ ...func, semanticText: this.buildSemanticText(func) });
        }

        return functions;
    }

    // ─── Helpers ────────────────────────────────────────────────────────

    private isCommonKeyword(name: string): boolean {
        const keywords = new Set([
            'if', 'else', 'for', 'while', 'do', 'switch', 'case',
            'return', 'break', 'continue', 'try', 'catch', 'finally',
            'throw', 'new', 'delete', 'typeof', 'instanceof', 'void',
            'class', 'extends', 'implements', 'interface', 'enum',
            'import', 'export', 'default', 'from', 'as', 'require'
        ]);
        return keywords.has(name);
    }

    private dedup(functions: ParsedFunction[]): ParsedFunction[] {
        const seen = new Set<string>();
        return functions.filter(f => {
            const key = `${f.name}:${f.lineNumber}`;
            if (seen.has(key)) { return false; }
            seen.add(key);
            return true;
        });
    }
}
