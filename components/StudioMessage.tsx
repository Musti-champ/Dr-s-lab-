

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { GoogleGenAI, Type } from "@google/genai";
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { prism, oneDark } from 'react-syntax-highlighter/dist/esm/styles/prism';
import CodeBlockHeader from './CodeBlockHeader';

import { 
    FileIcon, FolderIcon, StudioIcon, TerminalIcon, PlusIcon, CloseIcon,
    BugAntIcon, ComputerDesktopIcon, DocumentTextIcon, CheckIcon, ArrowPathIcon,
    ChevronRightIcon, ChevronDownIcon, FilePlusIcon, FolderPlusIcon, MagnifyingGlassIcon,
    SparkleIcon, CloudArrowUpIcon, PuzzlePieceIcon, VercelIcon, AppwriteIcon, SupabaseIcon,
    FirebaseIcon, GoogleDriveIcon, GitHubIcon, ArrowTrendingUpIcon, ArchiveBoxIcon,
    DocumentArrowDownIcon, TrashIcon
} from './icons';


// --- TYPE DEFINITIONS ---
interface StudioMessageProps {
  content: string;
  theme: string;
}

interface StudioFile {
  path: string;
  language: string;
  content:string;
}

interface StudioContent {
  projectName: string;
  files: StudioFile[];
  explanation: string;
  terminalOutput: string;
  nextSteps: string;
}

interface TreeNode {
  name: string;
  path: string;
  type: 'file' | 'folder';
  children?: TreeNode[];
}

type TabType = 'file' | 'terminal' | 'console' | 'preview';

interface Tab {
    id: string;
    name: string;
    type: TabType;
    path?: string; // for file tabs
    content?: string; // for non-file tabs
}

interface GitCommit {
    id: string;
    message: string;
    timestamp: string;
    author: string;
    files: Map<string, Omit<StudioFile, 'path'>>;
    parentId: string | null;
}

interface Stash {
    id: number;
    message: string;
    branch: string;
    headCommitId: string;
    changes: {
        modified: Map<string, { oldContent: string; newContent: string }>;
        added: Map<string, Omit<StudioFile, 'path'>>;
        deleted: Map<string, Omit<StudioFile, 'path'>>;
        staged: Set<string>;
    }
}

interface PersistedState {
    projectName: string;
    localFiles: [string, Omit<StudioFile, 'path'>][];
    openTabs: Tab[];
    activeTabId: string | null;
    expandedFolders: string[];
    isGitInitialized: boolean;
    stagedFiles: string[];
    commits: GitCommit[];
    heads: [string, string][];
    currentBranch: string;
    stashes: Stash[];
    dirtyFiles: string[];
}

// --- CONSTANTS ---
const STORAGE_KEY = 'studio-project-state';
const AUTO_SAVE_DELAY = 1500; // ms

// --- HELPER FUNCTIONS ---

const loadStateFromLocalStorage = (): Partial<PersistedState> => {
    try {
        const savedState = localStorage.getItem(STORAGE_KEY);
        if (savedState) {
            const parsed = JSON.parse(savedState);
            // Reconstruct Maps and Sets
            if (parsed.localFiles) parsed.localFiles = new Map(parsed.localFiles);
            if (parsed.expandedFolders) parsed.expandedFolders = new Set(parsed.expandedFolders);
            if (parsed.stagedFiles) parsed.stagedFiles = new Set(parsed.stagedFiles);
            if (parsed.heads) parsed.heads = new Map(parsed.heads);
            if (parsed.dirtyFiles) parsed.dirtyFiles = new Set(parsed.dirtyFiles);
            if (parsed.commits) {
                parsed.commits.forEach((commit: GitCommit) => {
                   if (commit.files) commit.files = new Map(commit.files as any);
                });
            }
             if (parsed.stashes) {
                parsed.stashes.forEach((stash: Stash) => {
                   if (stash.changes.added) stash.changes.added = new Map(stash.changes.added as any);
                   if (stash.changes.modified) stash.changes.modified = new Map(stash.changes.modified as any);
                   if (stash.changes.deleted) stash.changes.deleted = new Map(stash.changes.deleted as any);
                   if (stash.changes.staged) stash.changes.staged = new Set(stash.changes.staged as any);
                });
            }
            return parsed;
        }
    } catch (error) {
        console.error("Failed to load project state from localStorage", error);
        localStorage.removeItem(STORAGE_KEY);
    }
    return {};
};


const buildFileTree = (files: StudioFile[]): TreeNode[] => {
    const root: TreeNode = { name: 'root', path: '', type: 'folder', children: [] };

    files.forEach(file => {
        // Ignore placeholder files for empty directories in the final tree
        if (file.path.endsWith('/.gitkeep')) return;

        const parts = file.path.split('/');
        let currentNode = root;

        parts.forEach((part, index) => {
            const isFile = index === parts.length - 1;
            const currentPath = parts.slice(0, index + 1).join('/');
            let childNode = currentNode.children?.find(child => child.name === part && child.path === currentPath);


            if (!childNode) {
                childNode = {
                    name: part,
                    path: currentPath,
                    type: isFile ? 'file' : 'folder',
                };
                 if (!isFile) {
                    childNode.children = [];
                }
                currentNode.children?.push(childNode);
            }
            
            if (!isFile) {
                currentNode = childNode;
            }
        });
    });

    const sortNodes = (nodes: TreeNode[]) => {
      nodes.sort((a, b) => {
        if (a.type === 'folder' && b.type === 'file') return -1;
        if (a.type === 'file' && b.type === 'folder') return 1;
        return a.name.localeCompare(b.name);
      });
      nodes.forEach(node => {
        if (node.children) {
          sortNodes(node.children);
        }
      });
    };
    
    if (root.children) {
        sortNodes(root.children);
    }

    return root.children || [];
};

const findLongestCommonPrefix = (strs: string[]): string => {
    if (!strs || strs.length === 0) return '';
    let prefix = strs[0];
    for (let i = 1; i < strs.length; i++) {
        while (strs[i].indexOf(prefix) !== 0) {
            prefix = prefix.substring(0, prefix.length - 1);
            if (prefix === '') return '';
        }
    }
    return prefix;
};


// --- SUB-COMPONENTS ---

// Forward declaration for recursive type
const FileTree: React.FC<{ 
    nodes: TreeNode[]; 
    onFileClick: (path: string, name: string) => void; 
    level?: number;
    expandedFolders: Set<string>;
    onToggleFolder: (path: string) => void;
}> = ({ nodes, onFileClick, level = 0, expandedFolders, onToggleFolder }) => (
    <div>
        {nodes.map(node => (
            <FileTreeNode key={node.path} node={node} onFileClick={onFileClick} level={level} expandedFolders={expandedFolders} onToggleFolder={onToggleFolder} />
        ))}
    </div>
);

const FileTreeNode: React.FC<{
  node: TreeNode;
  onFileClick: (path: string, name: string) => void;
  level: number;
  expandedFolders: Set<string>;
  onToggleFolder: (path: string) => void;
}> = ({ node, onFileClick, level, expandedFolders, onToggleFolder }) => {
  const isFolder = node.type === 'folder';
  const isExpanded = expandedFolders.has(node.path);

  const handleToggle = () => {
    if (isFolder) {
      onToggleFolder(node.path);
    } else {
      onFileClick(node.path, node.name);
    }
  };

  return (
    <div>
      <button
        onClick={handleToggle}
        className={`flex items-center space-x-1.5 py-1 w-full text-left rounded transition-colors duration-100 hover:bg-gray-100 dark:hover:bg-gray-700/50`}
        style={{ paddingLeft: `${level * 16}px` }}
        title={node.path}
      >
        {isFolder ? (
            <>
                {isExpanded ? <ChevronDownIcon className="w-3.5 h-3.5 flex-shrink-0" /> : <ChevronRightIcon className="w-3.5 h-3.5 flex-shrink-0" />}
                <FolderIcon className="w-4 h-4 text-yellow-500 dark:text-yellow-400 flex-shrink-0" />
            </>
        ) : (
            <FileIcon className="w-4 h-4 text-gray-500 flex-shrink-0 ml-[20px]" />
        )}
        <span className="text-sm text-gray-700 dark:text-gray-300 truncate">{node.name}</span>
      </button>
      {isFolder && isExpanded && node.children && (
        <FileTree nodes={node.children} onFileClick={onFileClick} level={level + 1} expandedFolders={expandedFolders} onToggleFolder={onToggleFolder} />
      )}
    </div>
  );
};

const CodeEditor: React.FC<{ content: string, language: string, onContentChange: (newContent: string) => void, theme: string }> = ({ content, language, onContentChange, theme }) => {
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const codeContainerRef = useRef<HTMLDivElement>(null);

    const syncScroll = () => {
        if (textareaRef.current && codeContainerRef.current) {
            codeContainerRef.current.scrollTop = textareaRef.current.scrollTop;
            codeContainerRef.current.scrollLeft = textareaRef.current.scrollLeft;
        }
    };
    
    const codeWithNewline = content.endsWith('\n') ? content : content + '\n';

    return (
        <div className={`relative w-full h-full font-mono text-sm ${theme === 'dark' ? 'bg-[#282c34]' : 'bg-gray-50'}`}>
            <textarea
                ref={textareaRef}
                value={content}
                onChange={(e) => onContentChange(e.target.value)}
                onScroll={syncScroll}
                className={`absolute inset-0 z-10 p-4 pl-16 resize-none border-0 bg-transparent text-transparent caret-current outline-none whitespace-pre-wrap break-normal ${theme === 'dark' ? 'text-white' : 'text-black'}`}
                spellCheck="false"
            />
            <div ref={codeContainerRef} className="overflow-auto h-full" aria-hidden="true">
                 <SyntaxHighlighter
                    style={theme === 'dark' ? oneDark : prism}
                    language={language}
                    showLineNumbers
                    wrapLines
                    lineNumberStyle={{ minWidth: '3.5em', paddingRight: '1.5em', textAlign: 'right', userSelect: 'none', color: theme === 'dark' ? '#888' : '#aaa' }}
                    PreTag="pre"
                    customStyle={{
                      margin: 0,
                      padding: '1rem',
                      backgroundColor: 'transparent',
                      minHeight: '100%',
                    }}
                    codeTagProps={{
                        style: {
                            fontFamily: 'inherit',
                            fontSize: 'inherit',
                            whiteSpace: 'pre-wrap',
                            wordBreak: 'break-all',
                        }
                    }}
                 >
                    {codeWithNewline}
                </SyntaxHighlighter>
            </div>
        </div>
    );
};

const SimulatedTerminal: React.FC<{ 
    initialOutput: string; 
    theme: string;
    files: Map<string, Omit<StudioFile, 'path'>>;
    onFilesUpdate: (filesUpdater: (files: Map<string, Omit<StudioFile, 'path'>>) => Map<string, Omit<StudioFile, 'path'>>) => void;
    projectName: string;
    gitState: any;
    onGitStateChange: (newGitState: any) => void;
}> = ({ initialOutput, theme, files, onFilesUpdate, projectName, gitState, onGitStateChange }) => {
    const [lines, setLines] = useState<(string | {command: string})[]>([initialOutput]);
    const [input, setInput] = useState('');
    const [cwd, setCwd] = useState('/');
    const [commandHistory, setCommandHistory] = useState<string[]>([]);
    const [historyIndex, setHistoryIndex] = useState(-1);
    const [lastAutocompleteOutput, setLastAutocompleteOutput] = useState<string | null>(null);
    const [lastTabPressTime, setLastTabPressTime] = useState(0);
    
    const { isGitInitialized, stagedFiles, commits, heads, currentBranch, stashes } = gitState;

    const endOfTerminalRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        endOfTerminalRef.current?.scrollIntoView();
    }, [lines, lastAutocompleteOutput]);
    
    useEffect(() => {
        inputRef.current?.focus();
    }, []);
    
    const getHeadCommit = useCallback(() => {
        if (!isGitInitialized) return null;
        const headCommitId = heads.get(currentBranch);
        return commits.find((c: GitCommit) => c.id === headCommitId) || null;
    }, [isGitInitialized, heads, currentBranch, commits]);

    const resolvePath = (targetPath: string): string => {
        if (!targetPath) return cwd;
        const isAbsolute = targetPath.startsWith('/');
        const parts = (isAbsolute ? targetPath : `${cwd}/${targetPath}`).split('/').filter(p => p);
        const resolvedParts: string[] = [];
        for (const part of parts) {
            if (part === '..') {
                resolvedParts.pop();
            } else if (part !== '.') {
                resolvedParts.push(part);
            }
        }
        return `/${resolvedParts.join('/')}`;
    };

    const isDirectory = (path: string): boolean => {
        if (path === '/') return true;
        const normalizedPath = path.endsWith('/') ? path : `${path}/`;
        for (const p of files.keys()) {
            if (p.startsWith(normalizedPath)) return true;
        }
        return false;
    };
    
    const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        setInput(e.target.value);
        setLastAutocompleteOutput(null);
    }
    
    const handleInputKeydown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Tab') {
            e.preventDefault();
            const parts = input.split(' ');
            const currentPart = parts[parts.length - 1] || '';
            const commands = ['clear', 'help', 'ls', 'cd', 'cat', 'mkdir', 'rm', 'git'];
            const gitSubCommands = ['init', 'add', 'commit', 'log', 'branch', 'status', 'checkout', 'rebase', 'stash'];
            let matchingEntries: string[] = [];
            let isPath = false;

            // Determine context: command, git subcommand, or path
            if (parts.length === 1) {
                matchingEntries = commands.filter(cmd => cmd.startsWith(currentPart));
            } else if (parts[0] === 'git' && parts.length === 2) {
                matchingEntries = gitSubCommands.filter(sub => sub.startsWith(currentPart));
            } else {
                isPath = true;
                const pathPrefix = currentPart.substring(0, currentPart.lastIndexOf('/') + 1);
                const partialName = currentPart.substring(currentPart.lastIndexOf('/') + 1);
                const targetDir = resolvePath(pathPrefix || '.');
                
                const entries = new Set<string>();
                const dirPrefix = targetDir === '/' ? '' : `${targetDir.substring(1)}/`;
                for (const p of files.keys()) {
                    if (p.startsWith(dirPrefix)) {
                        const remaining = p.substring(dirPrefix.length);
                        if (!remaining) continue; // Don't include the parent dir itself
                        
                        const entryName = remaining.split('/')[0];
                        const isDir = remaining.includes('/');
                        entries.add(entryName + (isDir ? '/' : ''));
                    }
                }
                matchingEntries = Array.from(entries).filter(entry => entry.startsWith(partialName));
            }
            
            // Apply completion based on matches
            if (matchingEntries.length === 1) {
                const completion = matchingEntries[0];
                const partToReplaceIndex = currentPart.lastIndexOf('/') + 1;
                parts[parts.length - 1] = currentPart.substring(0, partToReplaceIndex) + completion;
                
                const trailingChar = completion.endsWith('/') ? '' : ' ';
                setInput(parts.join(' ') + trailingChar);
                setLastTabPressTime(0);

            } else if (matchingEntries.length > 1) {
                const now = Date.now();
                if (now - lastTabPressTime < 500) { // Double tab: show options
                    setLastAutocompleteOutput(matchingEntries.join('   '));
                } else { // Single tab: complete common prefix
                    const commonPrefix = findLongestCommonPrefix(matchingEntries);
                    const partialName = isPath ? currentPart.substring(currentPart.lastIndexOf('/') + 1) : currentPart;
                    if (commonPrefix.length > partialName.length) {
                        const partToReplaceIndex = currentPart.lastIndexOf('/') + 1;
                        parts[parts.length - 1] = currentPart.substring(0, partToReplaceIndex) + commonPrefix;
                        setInput(parts.join(' '));
                    }
                }
                setLastTabPressTime(now);
            } else {
                 setLastTabPressTime(0); // No matches, reset timer
            }
        } else if (e.key === 'Enter' && input.trim()) {
            const fullCommand = input.trim();
            const newHistory = [fullCommand, ...commandHistory];
            setCommandHistory(newHistory);
            setHistoryIndex(-1);

            const [command, ...args] = fullCommand.split(/\s+/);
            let output: string | null = '';

            onFilesUpdate(currentFiles => {
                const newFiles = new Map(currentFiles);

                switch(command) {
                    case 'clear':
                        setLines([]);
                        output = null;
                        break;
                    case 'help':
                        output = 'Available commands: help, clear, ls, cd, cat, mkdir, rm, git';
                        break;
                    case 'ls': {
                        const targetPath = resolvePath(args[0] || '.');
                        if (!isDirectory(targetPath)) {
                            output = `ls: ${args[0] || '.'}: No such file or directory`;
                            break;
                        }
                        const entries = new Set<string>();
                        const prefix = targetPath === '/' ? '' : `${targetPath.substring(1)}/`;
                        
                        for (const p of files.keys()) {
                            if (p.startsWith(prefix)) {
                                const remaining = p.substring(prefix.length);
                                const firstPart = remaining.split('/')[0];
                                if (remaining.includes('/')) {
                                    entries.add(`${firstPart}/`);
                                } else {
                                    entries.add(firstPart);
                                }
                            }
                        }
                        output = Array.from(entries).sort().join('\n');
                        break;
                    }
                    case 'cd': {
                        const targetPath = resolvePath(args[0] || '/');
                        if (isDirectory(targetPath)) {
                            setCwd(targetPath === '/' ? '/' : targetPath);
                            output = null;
                        } else {
                            output = `cd: ${args[0]}: No such file or directory`;
                        }
                        break;
                    }
                    case 'cat': {
                        if (!args[0]) {
                            output = 'usage: cat [filename]';
                            break;
                        }
                        const targetPath = resolvePath(args[0]);
                        const pathKey = targetPath.substring(1);
                        output = newFiles.get(pathKey)?.content ?? `cat: ${args[0]}: No such file or directory`;
                        break;
                    }
                    case 'mkdir': {
                        if (!args[0]) {
                            output = 'usage: mkdir [dirname]';
                            break;
                        }
                        const targetPath = resolvePath(args[0]);
                        const pathKey = `${targetPath.substring(1)}/.gitkeep`;
                        if (isDirectory(targetPath) || newFiles.has(pathKey)) {
                            output = `mkdir: ${args[0]}: File exists`;
                        } else {
                            newFiles.set(pathKey, { content: '', language: 'text' });
                            output = null;
                        }
                        break;
                    }
                    case 'rm': {
                        if (!args[0]) {
                            output = 'usage: rm [file_or_directory]';
                            break;
                        }
                        const targetPath = resolvePath(args[0]);
                        const pathKey = targetPath.substring(1);
                        let found = false;

                        if (isDirectory(targetPath)) { // It's a directory
                            const dirPrefix = `${pathKey}/`;
                            for (const p of newFiles.keys()) {
                                if (p.startsWith(dirPrefix) || p === `${pathKey}/.gitkeep` || p === pathKey) {
                                    newFiles.delete(p);
                                    found = true;
                                }
                            }
                        } else if (newFiles.has(pathKey)) { // It's a file
                            newFiles.delete(pathKey);
                            found = true;
                        }

                        if (found) {
                            output = null;
                        } else {
                            output = `rm: ${args[0]}: No such file or directory`;
                        }
                        break;
                    }
                    case 'git': {
                        const subCommand = args[0];
                        if (!isGitInitialized && subCommand !== 'init') {
                            output = "fatal: not a git repository (or any of the parent directories): .git";
                            break;
                        }
                        
                        let newGitState = {...gitState};

                        switch (subCommand) {
                            case 'init':
                                newGitState = {
                                    isGitInitialized: true,
                                    heads: new Map([['main', '']]),
                                    currentBranch: 'main',
                                    commits: [],
                                    stagedFiles: new Set(),
                                    stashes: []
                                };
                                output = 'Initialized empty Git repository.';
                                break;
                            case 'add': {
                                const fileToAdd = args[1];
                                if (!fileToAdd) {
                                    output = 'Nothing specified, nothing added.\nMaybe you wanted to say \'git add .\'?';
                                    break;
                                }
                                const newStaged = new Set(stagedFiles);
                                const headCommit = getHeadCommit();
                                const lastCommitFiles = headCommit?.files ?? new Map();
                                if (fileToAdd === '.') {
                                    files.forEach((_, path) => newStaged.add(path));
                                    lastCommitFiles.forEach((_, path) => {
                                        if (!files.has(path)) newStaged.add(path);
                                    });
                                    output = `Staged all changes.`;
                                } else {
                                    const resolvedFile = resolvePath(fileToAdd).substring(1);
                                    if (files.has(resolvedFile) || lastCommitFiles.has(resolvedFile)) {
                                        newStaged.add(resolvedFile);
                                        output = `Staged '${fileToAdd}'.`;
                                    } else {
                                        output = `fatal: pathspec '${fileToAdd}' did not match any files`;
                                    }
                                }
                                newGitState.stagedFiles = newStaged;
                                break;
                            }
                            case 'commit': {
                                if (args[1] === '-m' && args[2]) {
                                    if (stagedFiles.size === 0) {
                                        output = 'nothing to commit, working tree clean';
                                        break;
                                    }
                                    const message = args.slice(2).join(' ').replace(/"/g, '');
                                    const parentCommit = getHeadCommit();
                                    const filesToCommit = new Map(parentCommit?.files);

                                    stagedFiles.forEach((path: string) => {
                                        if (files.has(path)) {
                                            filesToCommit.set(path, files.get(path)!);
                                        } else {
                                            filesToCommit.delete(path);
                                        }
                                    });

                                    const newCommit: GitCommit = {
                                        id: Math.random().toString(36).substring(2, 9),
                                        message,
                                        author: 'User <user@example.com>',
                                        timestamp: new Date().toString(),
                                        files: filesToCommit,
                                        parentId: parentCommit?.id || null
                                    };
                                    
                                    newGitState.commits = [...commits, newCommit];
                                    newGitState.heads = new Map(heads).set(currentBranch, newCommit.id);
                                    const filesChangedCount = stagedFiles.size;
                                    newGitState.stagedFiles = new Set();
                                    output = `[${currentBranch} ${!parentCommit ? '(root-commit) ' : ''}${newCommit.id}] ${message}\n ${filesChangedCount} files changed`;
                                } else {
                                    output = 'usage: git commit -m "commit message"';
                                }
                                break;
                            }
                            case 'log':
                                let currentCommitId = heads.get(currentBranch);
                                let logOutput = [];
                                while(currentCommitId) {
                                    const c = commits.find((co: GitCommit) => co.id === currentCommitId);
                                    if (!c) break;
                                    const isHead = heads.get(currentBranch) === c.id;
                                    logOutput.push(`commit ${c.id}${isHead ? ` (HEAD -> ${currentBranch})` : ''}\nAuthor: ${c.author}\nDate:   ${c.timestamp}\n\n\t${c.message}`);
                                    currentCommitId = c.parentId;
                                }
                                output = logOutput.join('\n\n');
                                if (!output) output = 'No commits yet.';
                                break;
                            case 'branch':
                                if (args[1]) {
                                    const newBranchName = args[1];
                                    if (heads.has(newBranchName)) {
                                        output = `fatal: A branch named '${newBranchName}' already exists.`;
                                    } else {
                                        const headCommitId = heads.get(currentBranch) || '';
                                        newGitState.heads = new Map(heads).set(newBranchName, headCommitId);
                                        output = `Branch '${newBranchName}' created.`;
                                    }
                                } else {
                                    output = Array.from(heads.keys()).sort().map((b: string) => (b === currentBranch ? `* ${b}` : `  ${b}`)).join('\n');
                                }
                                break;
                            case 'checkout': {
                                const branchName = args[1];
                                if (!branchName) {
                                    output = 'usage: git checkout <branch>';
                                    break;
                                }
                                if (!heads.has(branchName)) {
                                    output = `error: pathspec '${branchName}' did not match any file(s) known to git`;
                                    break;
                                }
                                newGitState.currentBranch = branchName;
                                const branchCommitId = heads.get(branchName);
                                const branchCommit = commits.find((c: GitCommit) => c.id === branchCommitId);
                                newFiles.clear();
                                // Fix: Provide explicit type arguments for new Map() to avoid type inference issues.
                                (branchCommit?.files ?? new Map<string, Omit<StudioFile, "path">>()).forEach((val: any, key: any) => newFiles.set(key, val));
                                newGitState.stagedFiles = new Set();
                                output = `Switched to branch '${branchName}'`;
                                break;
                            }
                            case 'rebase': {
                                const targetBranch = args[1];
                                if (!targetBranch) { output = 'usage: git rebase <branch>'; break; }
                                if (!heads.has(targetBranch)) { output = `fatal: invalid upstream '${targetBranch}'`; break; }
                                if (targetBranch === currentBranch) { output = `Current branch ${currentBranch} is up to date.`; break; }

                                const targetCommitId = heads.get(targetBranch)!;
                                let targetHistoryIds = new Set<string | null>();
                                let tcId: string | null = targetCommitId;
                                while(tcId) { targetHistoryIds.add(tcId); const c = commits.find((co: GitCommit) => co.id === tcId); tcId = c?.parentId ?? null; }
                                
                                let commitsToReplay: GitCommit[] = [];
                                let currentCommitId: string | null = heads.get(currentBranch)!;
                                while(currentCommitId && !targetHistoryIds.has(currentCommitId)) {
                                    const commit = commits.find((c: GitCommit) => c.id === currentCommitId);
                                    if(commit) commitsToReplay.unshift(commit);
                                    currentCommitId = commit?.parentId ?? null;
                                }

                                if (commitsToReplay.length === 0) { output = `Current branch ${currentBranch} is up to date.`; break; }
                                
                                let lastReplayedCommitId = targetCommitId;
                                const newCommitsList: GitCommit[] = [...commits];

                                for (const commit of commitsToReplay) {
                                    const newCommit = {
                                        ...commit,
                                        id: Math.random().toString(36).substring(2, 9),
                                        parentId: lastReplayedCommitId,
                                        timestamp: new Date().toString(),
                                    };
                                    newCommitsList.push(newCommit);
                                    lastReplayedCommitId = newCommit.id;
                                }
                                newGitState.commits = newCommitsList;
                                newGitState.heads = new Map(heads).set(currentBranch, lastReplayedCommitId);
                                const newHeadCommit = newCommitsList.find((c: GitCommit) => c.id === lastReplayedCommitId);
                                newFiles.clear();
                                (newHeadCommit?.files ?? new Map()).forEach((val: any, key: any) => newFiles.set(key, val));
                                output = `Successfully rebased and updated ${currentBranch}.`;
                                break;
                            }
                            case 'stash': {
                                const headCommit = getHeadCommit();
                                if (!headCommit) { output = 'Cannot stash without a commit.'; break; }
                                
                                const changes = {
                                    modified: new Map(), added: new Map(), deleted: new Map(), staged: new Set(stagedFiles)
                                };
                                let hasChanges = false;
                                
                                files.forEach((fileData, path) => {
                                    const headFile = headCommit.files.get(path);
                                    if (!headFile) { changes.added.set(path, fileData); hasChanges = true; }
                                    else if (headFile.content !== fileData.content) { changes.modified.set(path, { oldContent: headFile.content, newContent: fileData.content }); hasChanges = true; }
                                });
                                headCommit.files.forEach((fileData: any, path: string) => {
                                    if (!files.has(path)) { changes.deleted.set(path, fileData); hasChanges = true; }
                                });

                                if (!hasChanges) { output = 'No local changes to save'; break; }

                                const newStash: Stash = {
                                    id: stashes.length,
                                    message: `WIP on ${currentBranch}: ${headCommit.id.substring(0, 7)} ${headCommit.message}`,
                                    branch: currentBranch,
                                    headCommitId: headCommit.id,
                                    changes,
                                };
                                newGitState.stashes = [newStash, ...stashes];
                                newFiles.clear();
                                (headCommit.files ?? new Map()).forEach((val: any, key: any) => newFiles.set(key, val));
                                newGitState.stagedFiles = new Set();
                                output = 'Saved working directory and index state ' + newStash.message;
                                break;
                            }
                            case 'status': {
                                const headCommit = getHeadCommit();
                                const lastCommitFiles = headCommit?.files ?? new Map();
                                const stagedNew: string[] = [];
                                const stagedModified: string[] = [];
                                const stagedDeleted: string[] = [];
                                const modifiedNotStaged: string[] = [];
                                const deletedNotStaged: string[] = [];
                                const untracked: string[] = [];

                                files.forEach((fileData, path) => {
                                    if (path.endsWith('/.gitkeep')) return;
                                    const lastCommitFile = lastCommitFiles.get(path);
                                    if (!lastCommitFile) {
                                        if (stagedFiles.has(path)) stagedNew.push(path);
                                        else untracked.push(path);
                                    } else {
                                        if (fileData.content !== lastCommitFile.content) {
                                            if (stagedFiles.has(path)) stagedModified.push(path);
                                            else modifiedNotStaged.push(path);
                                        }
                                    }
                                });

                                lastCommitFiles.forEach((_: any, path: string) => {
                                    if (!files.has(path)) {
                                        if (stagedFiles.has(path)) stagedDeleted.push(path);
                                        else deletedNotStaged.push(path);
                                    }
                                });
                                
                                let statusOutput = `On branch ${currentBranch}\n\n`;
                                const hasStaged = stagedNew.length + stagedModified.length + stagedDeleted.length > 0;
                                if (hasStaged) {
                                    statusOutput += 'Changes to be committed:\n';
                                    stagedNew.forEach(p => statusOutput += `\t<span class="text-green-400">new file:   ${p}</span>\n`);
                                    stagedModified.forEach(p => statusOutput += `\t<span class="text-green-400">modified:   ${p}</span>\n`);
                                    stagedDeleted.forEach(p => statusOutput += `\t<span class="text-green-400">deleted:    ${p}</span>\n`);
                                    statusOutput += '\n';
                                }

                                const hasNotStaged = modifiedNotStaged.length + deletedNotStaged.length > 0;
                                if (hasNotStaged) {
                                    statusOutput += 'Changes not staged for commit:\n';
                                    modifiedNotStaged.forEach(p => statusOutput += `\t<span class="text-red-400">modified:   ${p}</span>\n`);
                                    deletedNotStaged.forEach(p => statusOutput += `\t<span class="text-red-400">deleted:    ${p}</span>\n`);
                                    statusOutput += '\n';
                                }
                                
                                if (untracked.length > 0) {
                                    statusOutput += 'Untracked files:\n';
                                    untracked.forEach(p => statusOutput += `\t<span class="text-red-400">${p}</span>\n`);
                                    statusOutput += '\n';
                                }

                                if (!hasStaged && !hasNotStaged && untracked.length === 0) {
                                    statusOutput += 'nothing to commit, working tree clean';
                                }
                                output = statusOutput.trim();
                                break;
                            }
                            default:
                                if (subCommand === 'stash' && (args[1] === 'pop' || args[1] === 'apply')) {
                                     const stashIndex = 0;
                                    if (stashes.length > 0) {
                                        const stashToApply = stashes[stashIndex];
                                        stashToApply.changes.added.forEach((file: any, path: string) => newFiles.set(path, file));
                                        stashToApply.changes.modified.forEach((change: any, path: string) => {
                                            const file = newFiles.get(path);
                                            if(file) newFiles.set(path, {...file, content: change.newContent});
                                        });
                                        stashToApply.changes.deleted.forEach((_: any, path: string) => newFiles.delete(path));
                                        
                                        // Fix: Explicitly cast the Set from the stash to Set<string> to match the expected type.
                                        newGitState.stagedFiles = stashToApply.changes.staged as unknown as Set<string>;
                                        
                                        if (args[1] === 'pop') {
                                            newGitState.stashes = stashes.slice(1);
                                            output = `Dropped refs/stash@{${stashIndex}} (${stashToApply.headCommitId})`;
                                        } else {
                                            output = `On branch ${currentBranch}\nChanges not staged for commit:\n... (changes applied)`;
                                        }
                                    } else {
                                        output = 'No stash found.';
                                    }
                                } else if (subCommand === 'stash' && args[1] === 'list') {
                                    output = stashes.map((s: Stash, i: number) => `stash@{${i}}: ${s.message}`).join('\n');
                                    if (!output) output = 'No stashes.';
                                } else {
                                    output = `'git ${subCommand}' is not a git command. See 'git --help'.`;
                                }
                                break;
                        }
                        onGitStateChange(newGitState);
                        break;
                    }
                    default:
                        output = `command not found: ${command}`;
                        break;
                }
                return newFiles;
            });

            const newLines: (string | {command: string})[] = [...lines, {command: fullCommand}];
            if (output !== null && output.trim().length > 0) {
                newLines.push(output);
            }
            setLines(newLines);
            setInput('');
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            if (commandHistory.length > 0) {
                const newIndex = Math.min(historyIndex + 1, commandHistory.length - 1);
                setHistoryIndex(newIndex);
                setInput(commandHistory[newIndex] || '');
            }
        } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (historyIndex > -1) {
                const newIndex = Math.max(historyIndex - 1, -1);
                setHistoryIndex(newIndex);
                setInput(newIndex === -1 ? '' : commandHistory[newIndex] || '');
            }
        }

        if (e.key !== 'Tab') {
            setLastTabPressTime(0);
        }
    }
    
    const gitBranch = isGitInitialized ? ` (${currentBranch})` : '';
    const promptPrefix = `[${projectName}${gitBranch}:${cwd === '/' ? '' : '~'}${cwd === '/' ? '' : cwd}]$`;

    return (
        <div className={`w-full h-full p-4 font-mono text-sm overflow-y-auto ${theme === 'dark' ? 'bg-gray-900 text-gray-300' : 'bg-gray-50 text-gray-800'}`} onClick={() => inputRef.current?.focus()}>
           {lines.map((line, i) => (
               <div key={i}>
                   {typeof line === 'object' && 'command' in line ? (
                       <div className="flex items-center">
                           <span className="text-blue-400 mr-2 flex-shrink-0">{promptPrefix}</span>
                           <span>{line.command}</span>
                       </div>
                   ) : (
                       <pre className="whitespace-pre-wrap" dangerouslySetInnerHTML={{ __html: line }}></pre>
                   )}
               </div>
           ))}
            <div className="flex items-center">
               <span className="text-blue-400 mr-2 flex-shrink-0">{promptPrefix}</span>
               <input 
                    ref={inputRef}
                    type="text"
                    value={input}
                    onChange={handleInputChange}
                    onKeyDown={handleInputKeydown}
                    className="flex-1 bg-transparent focus:outline-none"
                    spellCheck="false"
               />
            </div>
            {lastAutocompleteOutput && (
                <pre className="whitespace-pre-wrap text-yellow-500">{lastAutocompleteOutput}</pre>
            )}
            <div ref={endOfTerminalRef} />
        </div>
    );
};

const LivePreview: React.FC<{ files: Map<string, Omit<StudioFile, 'path'>> }> = ({ files }) => {
    const [iframeSrcDoc, setIframeSrcDoc] = useState('<html><body style="color: #ccc; font-family: sans-serif; padding: 2rem;">Loading preview...</body></html>');
    const [isGenerating, setIsGenerating] = useState(false);

    const generateSrcDoc = useCallback(() => {
        setIsGenerating(true);
        const htmlFile = files.get('index.html');
        if (!htmlFile?.content) {
            setIframeSrcDoc('<html><body style="color: #ccc; font-family: sans-serif; padding: 2rem;">No index.html file found in the project.</body></html>');
            setIsGenerating(false);
            return;
        }

        const parser = new DOMParser();
        const doc = parser.parseFromString(htmlFile.content, 'text/html');

        const babelScript = doc.createElement('script');
        babelScript.src = 'https://unpkg.com/@babel/standalone@7.24.7/babel.min.js';
        doc.head.prepend(babelScript);

        const fileMap = new Map(Array.from(files.entries()).map(([path, data]) => [path.startsWith('./') ? path.substring(2) : path, data]));

        doc.querySelectorAll('link[rel="stylesheet"]').forEach(link => {
            const href = link.getAttribute('href')?.replace(/^\.\//, '');
            if (href && fileMap.has(href)) {
                const style = doc.createElement('style');
                style.textContent = fileMap.get(href)!.content;
                link.replaceWith(style);
            }
        });

        doc.querySelectorAll<HTMLScriptElement>('script[src]').forEach(script => {
            const src = script.getAttribute('src')?.replace(/^\.\//, '');
            if (src && fileMap.has(src)) {
                const newScript = doc.createElement('script');
                newScript.textContent = fileMap.get(src)!.content;
                newScript.setAttribute('type', 'text/babel');
                if (script.type === 'module') {
                    newScript.setAttribute('data-type', 'module');
                }
                script.replaceWith(newScript);
            }
        });
        
        const existingScripts = doc.querySelectorAll('script:not([src])');
        existingScripts.forEach(script => {
           if(script.textContent?.includes('React') || script.textContent?.includes('jsx')) {
               script.setAttribute('type', 'text/babel');
           }
        });

        const serializer = new XMLSerializer();
        setIframeSrcDoc(serializer.serializeToString(doc));
        setIsGenerating(false);

    }, [files]);

    useEffect(() => {
        const timeoutId = setTimeout(generateSrcDoc, 500); // Debounce
        return () => clearTimeout(timeoutId);
    }, [generateSrcDoc]);

    return (
        <div className="w-full h-full flex flex-col bg-white">
            <div className="flex-shrink-0 p-2 border-b border-gray-200 dark:border-gray-700 flex items-center justify-end bg-gray-50 dark:bg-gray-800/50">
                <button onClick={generateSrcDoc} disabled={isGenerating} className="flex items-center space-x-2 px-3 py-1 bg-gray-200 dark:bg-gray-600 rounded text-sm hover:bg-gray-300 dark:hover:bg-gray-500 disabled:opacity-50">
                    <ArrowPathIcon className={`w-4 h-4 ${isGenerating ? 'animate-spin' : ''}`} />
                    <span>Refresh</span>
                </button>
            </div>
            <iframe
                srcDoc={iframeSrcDoc}
                title="Live Preview"
                className="w-full h-full border-0"
                sandbox="allow-scripts"
            />
        </div>
    );
};

const PostDebugPrompt: React.FC<{
  onRerun: () => void;
  onPreview: () => void;
  onClose: () => void;
}> = ({ onRerun, onPreview, onClose }) => {
  return (
    <div className="absolute inset-0 bg-gray-900/60 backdrop-blur-sm flex items-center justify-center z-50 p-4 transition-opacity animate-fade-in">
      <div className="relative bg-white dark:bg-gray-800 rounded-lg shadow-xl p-6 w-full max-w-md text-center transform transition-all animate-scale-in">
        <div className="mx-auto flex items-center justify-center h-12 w-12 rounded-full bg-green-100 dark:bg-green-900">
          <CheckIcon className="h-6 w-6 text-green-600 dark:text-green-400" />
        </div>
        <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100 mt-4">Fixes Applied Successfully!</h3>
        <p className="text-sm text-gray-500 dark:text-gray-400 mt-2">
          The AI has updated the project files. What would you like to do next?
        </p>
        <div className="mt-6 flex flex-col sm:flex-row justify-center gap-3">
          <button onClick={onRerun} className="w-full flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium rounded-md border border-gray-300 dark:border-gray-600 hover:bg-gray-100 dark:hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500 dark:ring-offset-gray-800">
            <BugAntIcon className="w-4 h-4" />
            <span>Re-run Debugger</span>
          </button>
          <button onClick={onPreview} className="w-full flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium rounded-md border border-transparent bg-indigo-600 text-white hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500 dark:ring-offset-gray-800">
            <ComputerDesktopIcon className="w-4 h-4" />
            <span>Preview Changes</span>
          </button>
        </div>
         <button onClick={onClose} className="absolute top-2 right-2 p-1.5 rounded-full text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700">
          <CloseIcon className="w-5 h-5" />
        </button>
      </div>
    </div>
  );
};


// --- MAIN COMPONENT ---
export const StudioMessage: React.FC<StudioMessageProps> = ({ content, theme }) => {
    const initialState = useMemo(() => loadStateFromLocalStorage(), []);
    
    const [projectName, setProjectName] = useState(initialState.projectName || '');
    const [localFiles, setLocalFiles] = useState<Map<string, Omit<StudioFile, 'path'>>>(initialState.localFiles as any || new Map());
    const [openTabs, setOpenTabs] = useState<Tab[]>(initialState.openTabs || []);
    const [activeTabId, setActiveTabId] = useState<string | null>(initialState.activeTabId || null);
    const [isAddMenuOpen, setIsAddMenuOpen] = useState(false);
    const [isDebugging, setIsDebugging] = useState(false);
    const [showPostDebugPrompt, setShowPostDebugPrompt] = useState(false);
    const [expandedFolders, setExpandedFolders] = useState<Set<string>>(initialState.expandedFolders as any || new Set());
    const [isCreateMenuOpen, setIsCreateMenuOpen] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    const [fileExplanations, setFileExplanations] = useState<Map<string, string>>(new Map());
    const [isExplaining, setIsExplaining] = useState<string | null>(null);
    const [dirtyFiles, setDirtyFiles] = useState<Set<string>>(initialState.dirtyFiles as any || new Set());
    const [isDeployMenuOpen, setIsDeployMenuOpen] = useState(false);
    const [isMarketplaceMenuOpen, setIsMarketplaceMenuOpen] = useState(false);
    const [isProjectMenuOpen, setIsProjectMenuOpen] = useState(false);
    const [gitState, setGitState] = useState({
        isGitInitialized: initialState.isGitInitialized || false,
        stagedFiles: initialState.stagedFiles as any || new Set(),
        commits: initialState.commits || [],
        heads: initialState.heads as any || new Map([['main', '']]),
        currentBranch: initialState.currentBranch || 'main',
        stashes: initialState.stashes || [],
    });

    const saveStateTimeoutRef = useRef<number | null>(null);
    const addMenuRef = useRef<HTMLDivElement>(null);
    const createMenuRef = useRef<HTMLDivElement>(null);
    const deployMenuRef = useRef<HTMLDivElement>(null);
    const marketplaceMenuRef = useRef<HTMLDivElement>(null);
    const projectMenuRef = useRef<HTMLDivElement>(null);
    const autoSaveTimeouts = useRef<Map<string, number>>(new Map());
    
    const parsedContent: StudioContent | null = useMemo(() => {
        try {
            const cleanContent = content.replace(/^```json\n?/, '').replace(/\n?```$/, '');
            return JSON.parse(cleanContent);
        } catch (e) {
            console.error("Failed to parse StudioMessage content:", e);
            return null;
        }
    }, [content]);

    const fileTree = useMemo(() => {
        const filesArray = Array.from(localFiles.entries()).map(([path, data]) => ({
            path,
            content: data.content,
            language: data.language,
        }));
        return buildFileTree(filesArray);
    }, [localFiles]);
    
    // Effect to handle saving state to localStorage
    useEffect(() => {
        if (saveStateTimeoutRef.current) {
            clearTimeout(saveStateTimeoutRef.current);
        }

        saveStateTimeoutRef.current = window.setTimeout(() => {
            try {
                 const stateToSave: PersistedState = {
                    projectName,
                    localFiles: Array.from(localFiles.entries()),
                    openTabs,
                    activeTabId,
                    expandedFolders: Array.from(expandedFolders),
                    isGitInitialized: gitState.isGitInitialized,
                    stagedFiles: Array.from(gitState.stagedFiles as any),
                    commits: gitState.commits.map(commit => ({ ...commit, files: Array.from(commit.files.entries()) as any})),
                    heads: Array.from(gitState.heads.entries()),
                    currentBranch: gitState.currentBranch,
                    stashes: gitState.stashes.map(stash => ({
                        ...stash,
                        changes: {
                            ...stash.changes,
                            added: Array.from(stash.changes.added.entries()) as any,
                            modified: Array.from(stash.changes.modified.entries()) as any,
                            deleted: Array.from(stash.changes.deleted.entries()) as any,
                            staged: Array.from(stash.changes.staged) as any,
                        }
                    })),
                    dirtyFiles: Array.from(dirtyFiles),
                };
                localStorage.setItem(STORAGE_KEY, JSON.stringify(stateToSave));
            } catch (error) {
                console.error("Failed to save project state to localStorage", error);
            }
        }, 1000);

        return () => {
            if (saveStateTimeoutRef.current) clearTimeout(saveStateTimeoutRef.current);
        };
    }, [projectName, localFiles, openTabs, activeTabId, expandedFolders, gitState, dirtyFiles]);
    

    // Effect to initialize state from parsed content ONLY if no saved state exists
    useEffect(() => {
        const hasSavedState = !!localStorage.getItem(STORAGE_KEY);
        if (parsedContent && !hasSavedState) {
            const readmeFile = { path: 'README.md', language: 'markdown', content: parsedContent.explanation };
            const allFiles = [...parsedContent.files, readmeFile];
            const newFilesMap = new Map(allFiles.map(f => [f.path, { content: f.content, language: f.language }]));
            
            setLocalFiles(newFilesMap);
            setProjectName(parsedContent.projectName || 'New Project');
            setDirtyFiles(new Set());
            
            if (openTabs.length === 0) {
              const readmeTab: Tab = { id: 'file-README.md', name: 'README.md', type: 'file', path: 'README.md' };
              setOpenTabs([readmeTab]);
              setActiveTabId(readmeTab.id);
            }
        }
    }, [parsedContent]);
    

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
          if (addMenuRef.current && !addMenuRef.current.contains(event.target as Node)) setIsAddMenuOpen(false);
          if (createMenuRef.current && !createMenuRef.current.contains(event.target as Node)) setIsCreateMenuOpen(false);
          if (deployMenuRef.current && !deployMenuRef.current.contains(event.target as Node)) setIsDeployMenuOpen(false);
          if (marketplaceMenuRef.current && !marketplaceMenuRef.current.contains(event.target as Node)) setIsMarketplaceMenuOpen(false);
          if (projectMenuRef.current && !projectMenuRef.current.contains(event.target as Node)) setIsProjectMenuOpen(false);
        };
        document.addEventListener("mousedown", handleClickOutside);
        return () => document.removeEventListener("mousedown", handleClickOutside);
    }, []);

    const handleToggleFolder = (path: string) => {
        setExpandedFolders(prev => {
            const newSet = new Set(prev);
            if (newSet.has(path)) {
                newSet.delete(path);
            } else {
                newSet.add(path);
            }
            return newSet;
        });
    };

    const handleOpenFile = (path: string, name: string) => {
        const tabId = `file-${path}`;
        if (!openTabs.some(tab => tab.id === tabId)) {
            setOpenTabs(prev => [...prev, { id: tabId, name, type: 'file', path }]);
        }
        setActiveTabId(tabId);
    };

    const handleCloseTab = (tabIdToClose: string) => {
        const tabToClose = openTabs.find(t => t.id === tabIdToClose);
        if (tabToClose?.path && dirtyFiles.has(tabToClose.path)) {
            if (!window.confirm("You have unsaved changes. Are you sure you want to close this tab and discard them for this session?")) {
                return;
            }
        }

        const newTabs = openTabs.filter(tab => tab.id !== tabIdToClose);
        if (activeTabId === tabIdToClose) {
            const closingTabIndex = openTabs.findIndex(tab => tab.id === tabIdToClose);
            const newActiveTab = newTabs[closingTabIndex] || newTabs[closingTabIndex - 1] || null;
            setActiveTabId(newActiveTab ? newActiveTab.id : null);
        }
        setOpenTabs(newTabs);

        if (tabToClose?.path) {
            setDirtyFiles(prev => {
                const newDirty = new Set(prev);
                newDirty.delete(tabToClose.path!);
                return newDirty;
            });
        }
    };
    
    const handleOpenTab = (type: TabType, name: string, id: string) => {
      const tabId = `${type}-${id}`;
       if (!openTabs.some(tab => tab.id === tabId)) {
            setOpenTabs(prev => [...prev, { id: tabId, name, type }]);
        }
       setActiveTabId(tabId);
    }
    
    const handleFileContentChange = (path: string, newContent: string) => {
        setLocalFiles(prev => new Map(prev).set(path, { ...prev.get(path)!, content: newContent }));
        
        setDirtyFiles(prev => new Set(prev).add(path));

        if (autoSaveTimeouts.current.has(path)) {
            clearTimeout(autoSaveTimeouts.current.get(path));
        }

        const timeoutId = window.setTimeout(() => {
            setDirtyFiles(prev => {
                const newDirty = new Set(prev);
                newDirty.delete(path);
                return newDirty;
            });
            autoSaveTimeouts.current.delete(path);
        }, AUTO_SAVE_DELAY);
        autoSaveTimeouts.current.set(path, timeoutId);
    };

    const handleCreate = (type: 'file' | 'folder') => {
        const path = prompt(`Enter the path for the new ${type}:`, '');
        if (!path) return;
        
        setLocalFiles(prev => {
            const newFiles = new Map(prev);
            if (type === 'file') {
                 if (newFiles.has(path)) {
                    alert('File already exists.');
                    return newFiles;
                }
                const parts = path.split('.');
                const lang = parts.length > 1 ? parts.pop() : 'text';
                newFiles.set(path, { content: '', language: lang! });
                handleOpenFile(path, path.split('/').pop()!);
            } else { // folder
                const folderPath = path.endsWith('/') ? path : `${path}/`;
                const placeholder = `${folderPath}.gitkeep`;
                 if (Array.from(newFiles.keys()).some(k => k.startsWith(folderPath))) {
                    alert('Folder already exists.');
                    return newFiles;
                }
                newFiles.set(placeholder, { content: '', language: 'text' });
                setExpandedFolders(prev => new Set(prev).add(path));
            }
            return newFiles;
        });
        setIsCreateMenuOpen(false);
    };
    
    const runDebugger = async () => {
        setIsDebugging(true);
        const allCode = Array.from(localFiles.entries())
            .map(([path, data]) => `--- File: ${path} ---\n${data.content}`)
            .join('\n\n');

        const prompt = `**AI Debugger Task:**\nAnalyze the following code for bugs, errors, or potential improvements. Provide a JSON object containing a brief report and an array of necessary fixes.\n\n**Code:**\n${allCode}`;

        try {
            const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
            const response = await ai.models.generateContent({
                model: 'gemini-2.5-flash',
                contents: prompt,
                config: {
                    responseMimeType: "application/json",
                    responseSchema: {
                        type: Type.OBJECT,
                        properties: {
                            report: { type: Type.STRING, description: "A brief summary of the issues found." },
                            fixes: {
                                type: Type.ARRAY,
                                items: {
                                    type: Type.OBJECT,
                                    properties: {
                                        filePath: { type: Type.STRING },
                                        newContent: { type: Type.STRING }
                                    },
                                    required: ["filePath", "newContent"]
                                }
                            }
                        },
                        required: ["report", "fixes"]
                    }
                }
            });

            const result = JSON.parse(response.text);
            
            setLocalFiles(prev => {
                const newFiles = new Map(prev);
                result.fixes.forEach((fix: { filePath: string; newContent: string }) => {
                    if (newFiles.has(fix.filePath)) {
                        newFiles.set(fix.filePath, { ...newFiles.get(fix.filePath)!, content: fix.newContent });
                    }
                });
                return newFiles;
            });

            setShowPostDebugPrompt(true);

        } catch (error) {
            console.error("Debugger failed:", error);
            alert("The AI debugger encountered an error. Please check the console for details.");
        } finally {
            setIsDebugging(false);
        }
    };
    
    const generateExplanation = async (filePath: string) => {
        const fileContent = localFiles.get(filePath)?.content;
        if (!fileContent) return;

        setIsExplaining(filePath);
        const prompt = `Explain the following code from the file "${filePath}". Be concise and clear. Format your response in markdown.\n\n---\n\n${fileContent}`;

        try {
            const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
            const response = await ai.models.generateContent({ model: 'gemini-2.5-flash', contents: prompt });
            setFileExplanations(prev => new Map(prev).set(filePath, response.text));
        } catch (error) {
            console.error("Explanation generation failed:", error);
            setFileExplanations(prev => new Map(prev).set(filePath, "Error: Could not generate explanation."));
        } finally {
            setIsExplaining(null);
        }
    };
    
    const filteredFileTree = useMemo(() => {
        if (!searchQuery) {
            return fileTree;
        }
        const lowerCaseQuery = searchQuery.toLowerCase();

        const filterNodes = (nodes: TreeNode[]): TreeNode[] => {
            const result: TreeNode[] = [];
            for (const node of nodes) {
                if (node.type === 'file') {
                    const fileData = localFiles.get(node.path);
                    const contentMatches = fileData && fileData.content.toLowerCase().includes(lowerCaseQuery);
                    if (node.name.toLowerCase().includes(lowerCaseQuery) || contentMatches) {
                        result.push(node);
                    }
                } else { // folder
                    const children = filterNodes(node.children || []);
                    if (node.name.toLowerCase().includes(lowerCaseQuery) || children.length > 0) {
                        result.push({ ...node, children });
                    }
                }
            }
            return result;
        };

        return filterNodes(fileTree);
    }, [searchQuery, fileTree, localFiles]);


    if (!parsedContent && !initialState.projectName) {
        return (
            <div className="text-red-500 p-4 bg-red-100 dark:bg-red-900/50 rounded-lg">
                Error: Could not parse or load Studio project data. The content may be malformed or localStorage access is restricted.
            </div>
        );
    }
    
    const activeTab = openTabs.find(tab => tab.id === activeTabId);
    
    const renderTabContent = () => {
        if (!activeTab) return <div className="p-4 text-gray-500">No file selected.</div>;
        switch(activeTab.type) {
            case 'file':
                const fileData = localFiles.get(activeTab.path!);
                if (!fileData) return <div className="p-4 text-red-500">Error: File not found.</div>;
                return <CodeEditor 
                    content={fileData.content} 
                    language={fileData.language} 
                    onContentChange={(newContent) => handleFileContentChange(activeTab.path!, newContent)}
                    theme={theme}
                />;
            case 'terminal':
                return <SimulatedTerminal 
                    initialOutput={parsedContent?.terminalOutput || 'Terminal started.'} 
                    theme={theme}
                    files={localFiles}
                    onFilesUpdate={setLocalFiles}
                    projectName={projectName}
                    gitState={gitState}
                    onGitStateChange={setGitState}
                />;
            case 'preview':
                 return <LivePreview files={localFiles} />;
            default:
                return <div className="p-4">{activeTab.content || `${activeTab.name} tab.`}</div>;
        }
    };

    return (
        <div className="relative w-full max-w-none h-[85vh] bg-white dark:bg-gray-900 text-gray-800 dark:text-gray-200 border border-gray-200 dark:border-gray-700 rounded-lg shadow-lg flex flex-col overflow-hidden font-sans">
             {showPostDebugPrompt && (
                <PostDebugPrompt
                    onRerun={() => { setShowPostDebugPrompt(false); runDebugger(); }}
                    onPreview={() => { setShowPostDebugPrompt(false); handleOpenTab('preview', 'Live Preview', 'preview'); }}
                    onClose={() => setShowPostDebugPrompt(false)}
                />
            )}
             {isDebugging && (
                <div className="absolute inset-0 bg-gray-900/60 backdrop-blur-sm flex items-center justify-center z-40 text-white flex-col gap-4">
                    <BugAntIcon className="w-12 h-12 animate-pulse text-indigo-400" />
                    <p className="text-lg font-medium">AI Debugger is running...</p>
                    <p className="text-sm text-gray-300">Analyzing your code for bugs and improvements.</p>
                </div>
            )}
            
            {/* Top Navigation Bar */}
            <div className="flex items-center justify-between px-4 py-2 border-b border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800 flex-shrink-0">
                <div className="flex items-center gap-2">
                    <StudioIcon className="w-5 h-5 text-indigo-500" />
                    <h1 className="font-semibold text-lg">{projectName}</h1>
                </div>
                <div className="flex items-center gap-4 text-sm font-medium">
                    <button onClick={() => handleOpenTab('preview', 'Live Preview', 'preview')} className="hover:text-indigo-500 transition-colors">Live Preview</button>
                    
                    {/* Project Menu */}
                    <div className="relative" ref={projectMenuRef}>
                        <button onClick={() => setIsProjectMenuOpen(p => !p)} className="hover:text-indigo-500 transition-colors">Project</button>
                        {isProjectMenuOpen && (
                             <div className="absolute top-full right-0 mt-2 w-56 bg-white dark:bg-gray-800 rounded-md shadow-lg border dark:border-gray-700 z-30">
                                <button className="w-full text-left px-4 py-2 hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center gap-3"><DocumentArrowDownIcon className="w-4 h-4" /> Download Project</button>
                                <button onClick={() => { if (window.confirm("Are you sure? This will delete all your work in this session.")) localStorage.removeItem(STORAGE_KEY); window.location.reload(); }} className="w-full text-left px-4 py-2 hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center gap-3 text-red-500"><TrashIcon className="w-4 h-4" /> Clear Project Data</button>
                            </div>
                        )}
                    </div>
                    
                    {/* Deployments Menu */}
                    <div className="relative" ref={deployMenuRef}>
                        <button onClick={() => setIsDeployMenuOpen(p => !p)} className="hover:text-indigo-500 transition-colors">Deployments & Integrations</button>
                        {isDeployMenuOpen && (
                            <div className="absolute top-full right-0 mt-2 w-64 bg-white dark:bg-gray-800 rounded-md shadow-lg border dark:border-gray-700 z-30 p-2">
                                <h4 className="px-2 py-1 text-xs font-bold uppercase text-gray-500">Deploy</h4>
                                <a href="#" className="flex items-center gap-3 px-2 py-2 rounded hover:bg-gray-100 dark:hover:bg-gray-700"><VercelIcon className="w-5 h-5" /> Vercel</a>
                                <a href="#" className="flex items-center gap-3 px-2 py-2 rounded hover:bg-gray-100 dark:hover:bg-gray-700"><FirebaseIcon className="w-5 h-5" /> Firebase</a>
                                <a href="#" className="flex items-center gap-3 px-2 py-2 rounded hover:bg-gray-100 dark:hover:bg-gray-700"><SupabaseIcon className="w-5 h-5" /> Supabase</a>
                                <a href="#" className="flex items-center gap-3 px-2 py-2 rounded hover:bg-gray-100 dark:hover:bg-gray-700"><AppwriteIcon className="w-5 h-5" /> Appwrite</a>
                                <div className="my-1 border-t dark:border-gray-700"></div>
                                <h4 className="px-2 py-1 text-xs font-bold uppercase text-gray-500">Integrate</h4>
                                <a href="#" className="flex items-center gap-3 px-2 py-2 rounded hover:bg-gray-100 dark:hover:bg-gray-700"><GitHubIcon className="w-5 h-5" /> GitHub</a>
                                <a href="#" className="flex items-center gap-3 px-2 py-2 rounded hover:bg-gray-100 dark:hover:bg-gray-700"><GoogleDriveIcon className="w-5 h-5" /> Google Drive</a>
                            </div>
                        )}
                    </div>
                    
                     {/* Marketplace Menu */}
                    <div className="relative" ref={marketplaceMenuRef}>
                        <button onClick={() => setIsMarketplaceMenuOpen(p => !p)} className="hover:text-indigo-500 transition-colors">Marketplace</button>
                        {isMarketplaceMenuOpen && (
                            <div className="absolute top-full right-0 mt-2 w-56 bg-white dark:bg-gray-800 rounded-md shadow-lg border dark:border-gray-700 z-30 p-2">
                               <a href="#" className="flex items-center gap-3 px-2 py-2 rounded hover:bg-gray-100 dark:hover:bg-gray-700"><PuzzlePieceIcon className="w-5 h-5" /> Browse Extensions</a>
                            </div>
                        )}
                    </div>
                </div>
            </div>

            <div className="flex-1 flex overflow-hidden">
                {/* Left Panel: File Explorer */}
                <aside className="w-1/4 max-w-xs min-w-[200px] h-full flex flex-col border-r border-gray-200 dark:border-gray-700 bg-slate-50 dark:bg-slate-900/50 p-2">
                    <div className="flex items-center justify-between mb-2 flex-shrink-0">
                        <h2 className="font-semibold text-sm uppercase tracking-wider text-gray-500">Explorer</h2>
                        <div className="relative" ref={createMenuRef}>
                            <button onClick={() => setIsCreateMenuOpen(p => !p)} title="New File or Folder" className="p-1.5 rounded hover:bg-gray-200 dark:hover:bg-gray-700">
                                <PlusIcon className="w-4 h-4" />
                            </button>
                            {isCreateMenuOpen && (
                                <div className="absolute top-full right-0 mt-1 w-40 bg-white dark:bg-gray-800 rounded-md shadow-lg border dark:border-gray-700 z-20">
                                    <button onClick={() => handleCreate('file')} className="w-full text-left flex items-center gap-2 px-3 py-2 text-sm hover:bg-gray-100 dark:hover:bg-gray-700">
                                        <FilePlusIcon className="w-4 h-4" /> New File
                                    </button>
                                    <button onClick={() => handleCreate('folder')} className="w-full text-left flex items-center gap-2 px-3 py-2 text-sm hover:bg-gray-100 dark:hover:bg-gray-700">
                                        <FolderPlusIcon className="w-4 h-4" /> New Folder
                                    </button>
                                </div>
                            )}
                        </div>
                    </div>
                    <div className="relative mb-2 flex-shrink-0">
                        <MagnifyingGlassIcon className="w-4 h-4 absolute top-1/2 left-2 -translate-y-1/2 text-gray-400" />
                        <input
                            type="text"
                            placeholder="Search files..."
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            className="w-full pl-8 pr-2 py-1.5 text-sm bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 rounded-md focus:ring-1 focus:ring-indigo-500 focus:border-indigo-500"
                        />
                    </div>
                    <div className="flex-1 overflow-y-auto">
                        <FileTree nodes={filteredFileTree} onFileClick={handleOpenFile} expandedFolders={expandedFolders} onToggleFolder={handleToggleFolder} />
                    </div>
                </aside>
                
                 {/* Center and Right Panels */}
                <div className="flex-1 flex overflow-hidden">
                    {/* Center Panel: Editor/Terminal */}
                    <div className="flex-1 flex flex-col overflow-hidden">
                        {/* Tab Bar */}
                        <div className="flex-shrink-0 flex items-center border-b border-gray-200 dark:border-gray-700">
                             <div className="flex-1 flex items-center overflow-x-auto">
                                {openTabs.map(tab => (
                                    <button
                                        key={tab.id}
                                        onClick={() => setActiveTabId(tab.id)}
                                        className={`flex items-center space-x-2 px-4 py-2 text-sm border-r dark:border-gray-700 whitespace-nowrap ${activeTabId === tab.id ? 'bg-white dark:bg-gray-800 text-indigo-600 dark:text-indigo-400' : 'bg-gray-50 dark:bg-gray-800/50 hover:bg-gray-100 dark:hover:bg-gray-700/50'}`}
                                    >
                                        {tab.type === 'file' && <FileIcon className="w-4 h-4" />}
                                        {tab.type === 'terminal' && <TerminalIcon className="w-4 h-4" />}
                                        {tab.type === 'preview' && <ComputerDesktopIcon className="w-4 h-4" />}
                                        <span className={`${dirtyFiles.has(tab.path || '') ? 'italic' : ''}`}>{tab.name}</span>
                                        <button onClick={(e) => { e.stopPropagation(); handleCloseTab(tab.id); }} className="p-0.5 rounded-full hover:bg-gray-300 dark:hover:bg-gray-600">
                                            <CloseIcon className="w-3.5 h-3.5" />
                                        </button>
                                    </button>
                                ))}
                            </div>
                            <div className="flex items-center p-1">
                                <button onClick={runDebugger} disabled={isDebugging} title="Run AI Debugger" className="p-2 rounded hover:bg-gray-200 dark:hover:bg-gray-700 disabled:opacity-50">
                                    <BugAntIcon className="w-5 h-5 text-indigo-500"/>
                                </button>
                                <div className="relative" ref={addMenuRef}>
                                    <button onClick={() => setIsAddMenuOpen(p => !p)} title="Open New Tab" className="p-2 rounded hover:bg-gray-200 dark:hover:bg-gray-700">
                                        <PlusIcon className="w-5 h-5"/>
                                    </button>
                                    {isAddMenuOpen && (
                                        <div className="absolute top-full right-0 mt-1 w-48 bg-white dark:bg-gray-800 rounded-md shadow-lg border dark:border-gray-700 z-20">
                                            <button onClick={() => handleOpenTab('terminal', 'Terminal', 'main')} className="w-full text-left flex items-center gap-2 px-3 py-2 text-sm hover:bg-gray-100 dark:hover:bg-gray-700">
                                                <TerminalIcon className="w-4 h-4"/> New Terminal
                                            </button>
                                            <button onClick={() => handleOpenTab('preview', 'Live Preview', 'preview')} className="w-full text-left flex items-center gap-2 px-3 py-2 text-sm hover:bg-gray-100 dark:hover:bg-gray-700">
                                                <ComputerDesktopIcon className="w-4 h-4"/> Live Preview
                                            </button>
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>
                        {/* Tab Content */}
                        <main className="flex-1 bg-white dark:bg-gray-800 overflow-hidden">
                           {renderTabContent()}
                        </main>
                    </div>

                    {/* Right Panel: Explanation */}
                    <aside className="hidden lg:flex w-1/3 max-w-md min-w-[300px] h-full flex-col border-l border-gray-200 dark:border-gray-700 bg-slate-50 dark:bg-slate-900/50 p-4 overflow-y-auto">
                        {activeTab?.type === 'file' && activeTab.path ? (
                            <>
                                <div className="flex items-center justify-between mb-2">
                                    <h2 className="font-semibold flex items-center gap-2 text-gray-800 dark:text-gray-200"><DocumentTextIcon className="w-5 h-5"/> Explanation</h2>
                                    <button onClick={() => generateExplanation(activeTab.path!)} disabled={!!isExplaining} className="px-3 py-1 text-sm bg-indigo-600 text-white rounded hover:bg-indigo-700 disabled:bg-indigo-400 flex items-center gap-2">
                                        {isExplaining === activeTab.path ? <SparkleIcon className="w-4 h-4 animate-pulse" /> : <SparkleIcon className="w-4 h-4" />}
                                        <span>{isExplaining === activeTab.path ? 'Generating...' : 'Generate'}</span>
                                    </button>
                                </div>
                                <div className="prose prose-sm dark:prose-invert max-w-none text-gray-700 dark:text-gray-300">
                                    <ReactMarkdown remarkPlugins={[remarkGfm]}>
                                        {fileExplanations.get(activeTab.path) || parsedContent?.explanation || 'Click "Generate" for an explanation of this file.'}
                                    </ReactMarkdown>
                                </div>
                                {parsedContent?.nextSteps && (
                                     <div className="mt-6 pt-4 border-t dark:border-gray-600">
                                        <h3 className="font-semibold flex items-center gap-2 text-gray-800 dark:text-gray-200 mb-2"><ArrowTrendingUpIcon className="w-5 h-5" /> Suggested Next Steps</h3>
                                        <div className="prose prose-sm dark:prose-invert max-w-none text-gray-700 dark:text-gray-300">
                                            <ReactMarkdown remarkPlugins={[remarkGfm]}>{parsedContent.nextSteps}</ReactMarkdown>
                                        </div>
                                    </div>
                                )}
                            </>
                        ) : (
                           <div className="flex flex-col items-center justify-center h-full text-center text-gray-500">
                                <DocumentTextIcon className="w-12 h-12 mb-4" />
                                <h3 className="font-semibold">Code Explanation</h3>
                                <p className="text-sm">Select a file from the explorer to see its explanation and get AI-powered insights.</p>
                           </div>
                        )}
                    </aside>
                </div>
            </div>
        </div>
    );
};
