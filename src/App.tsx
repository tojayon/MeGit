import { useTranslation } from 'react-i18next';
import { editedRoute } from './lib/edge-route';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import {
  Check,
  CircleAlert,
  Group,
  GraduationCap,
  Link2,
  LoaderCircle,
  Menu,
  Plus,
  RefreshCw,
  Palette,
  Settings2,
  X,
} from 'lucide-react';
import type { Connection } from '@xyflow/react';
import type {
  FlowEdge,
  FlowGroup,
  FlowConnection,
  PortSide,
  Repository,
  RepoState,
  Snapshot,
} from '../shared/types';
import { FlowConnectionDialog } from './components/FlowConnectionDialog';
import { useWorkspace } from './lib/use-workspace';
import { api, request } from './lib/api';
import type { DevelopmentResourceReference, DevelopmentResourceView } from '../shared/development-resources';
import { createRefreshQueue } from './lib/refresh-queue';
import { FlowCanvas } from './components/FlowCanvas';
import { AddRepositoryDialog, Dialog, RelationDialog, TextDialog } from './components/Dialogs';
import { RepositoryPanel } from './components/RepositoryPanel';
import { CardRefDialog } from './components/CardRefDialog';
import { relationRefs } from '../shared/card-refs';
import { RelationPanel } from './components/RelationPanel';
import { PreferencesDialog } from './components/PreferencesDialog';
import { SettingsDialog } from './components/SettingsDialog';
import { DesktopWindowControls } from './components/DesktopWindow';
import { AssistantPanel } from './components/AssistantPanel';
import { AssistantLauncher } from './components/AssistantLauncher';
import { applyBoardOperations, boardSignature } from '../shared/assistant-board';
import { formatError, formatNotice, type NoticeMessage } from './lib/messages';
import { usePreferences } from './preferences/store';
import { BrandLogo } from './components/BrandLogo';
import { Tooltip } from './components/Tooltip';
import { GitCommandPreview } from './components/GitCommandPreview';
import { statusArguments } from '../shared/git-commands';
import { WorkspaceNavigation } from './components/WorkspaceNavigation';
import { DevelopmentResourcesPage } from './components/DevelopmentResourcesPage';
import { GroupDialog } from './components/GroupDialog';
import { GroupPanel } from './components/GroupPanel';
import { WorkflowSettingsDialog } from './components/WorkflowSettingsDialog';
import { IconButton } from './components/IconButton';
import { canvasElements, removeNode, resourceCardPosition, saveGroup, reconnectedFlowConnection } from './lib/whiteboard';
import { NotePanel } from './components/NotePanel';
import { Button } from './components/Button';
import { InspectorDock } from './components/InspectorDock';
import {
  emptyDock,
  openInspector,
  closeInspector,
  reconcileInspectors,
  type InspectorItem,
  isInspectorState,
} from './lib/inspector-dock';
import { focusWithoutTooltip } from './lib/overlays';
import { GitLearningDialog } from './components/GitLearningDialog';
import { RepositoryIndex } from './components/RepositoryIndex';
import { RepositoryAvatarDialog } from './components/RepositoryAvatarDialog';
import { RepositoryFilesDialog } from './components/RepositoryFilesDialog';
import { WorkflowHeader, workflowPanelId, workflowTabId } from './components/WorkflowHeader';
import { WorkspaceStatusbar } from './components/WorkspaceStatusbar';
import { useViewState, useViewIssue, viewStorage } from './lib/use-view-state';
import { isBoolean, isNullableText, isStrings, viewKey } from './lib/view-storage';

const dockKey = (boardId: string) => viewKey(boardId, 'dock', 'layout');

function updateDock(boardId: string, change: (state: typeof emptyDock) => typeof emptyDock) {
  const key = dockKey(boardId);
  const value = viewStorage.read(key);
  const state = isInspectorState(value) && value.boardId === boardId ? value : emptyDock;
  const next = change(state);
  if (next !== state) viewStorage.write(key, next);
}

type Modal =
  | 'add'
  | 'add-resource'
  | 'card-ref'
  | 'relation'
  | 'new-board'
  | 'help'
  | 'repositories'
  | 'preferences'
  | 'settings'
  | 'group'
  | 'group-details'
  | 'note-details'
  | 'flow-connection'
  | 'board-details'
  | null;

const restorableModal = (value: unknown): value is Modal =>
  value === null ||
  [
    'help',
    'repositories',
    'preferences',
    'board-details',
    'group-details',
    'note-details',
  ].includes(value as string);

const isWorkflowTabList = (value: unknown): value is string[] | null =>
  value === null || (isStrings(value) && new Set(value).size === value.length);

export default function App() {
  const { t } = useTranslation();
  const { issue, preferences } = usePreferences();
  const {
    workspace,
    update,
    selectBoard,
    updateViewport,
    error: workspaceError,
    saveStatus,
    relationsSaved,
    canRetrySave,
    retrySave,
    restore,
    canUndo,
    canRedo,
  } = useWorkspace();
  const error = formatError(workspaceError);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [selectedRepo, setSelectedRepo] = useViewState('app.repository', null, isNullableText);
  const [selectedEdge, setSelectedEdge] = useViewState('app.relation', null, isNullableText);
  const [selectedGroup, setSelectedGroup] = useViewState('app.group', null, isNullableText);
  const [selectedIds, setSelectedIds] = useViewState('app.selection', [], isStrings);
  const [modal, setModal] = useState<Modal>(() => {
    const saved = viewStorage.read('app.dialog');
    return restorableModal(saved) ? saved : null;
  });
  useLayoutEffect(() => {
    viewStorage.write('app.dialog', restorableModal(modal) ? modal : null);
  }, [modal]);
  const [learningOpen, setLearningOpen] = useViewState('app.learning', false, isBoolean);
  const [assistantOpen, setAssistantOpen] = useViewState('app.assistant', false, isBoolean);
  const viewIssue = useViewIssue();
  const [avatarRepositoryId, setAvatarRepositoryId] = useState<string | null>(null);
  const [repositoryFiles, setRepositoryFiles] = useState<string | null>(null);
  const [relationDraft, setRelationDraft] = useState<Partial<FlowEdge> | undefined>();
  const [connectionDraft, setConnectionDraft] = useState<Partial<FlowConnection> | undefined>();
  const [groupDraft, setGroupDraft] = useState<FlowGroup | undefined>();
  const [groupMembers, setGroupMembers] = useState<string[]>([]);
  const [notice, setNotice] = useState<{ text: NoticeMessage; error: boolean } | null>(null);
  const [sidebar, setSidebar] = useViewState('app.sidebar', false, isBoolean);
  const [resourcePage, setResourcePage] = useState<string | null>(null);
  const [visitedResources, setVisitedResources] = useState<string[]>([]);
  const [resourceTarget, setResourceTarget] = useState<DevelopmentResourceReference>();
  const [cardResources, setCardResources] = useState<DevelopmentResourceView>();
  const [cardResourcesFailed, setCardResourcesFailed] = useState(false);
  function openResources(
    repository?: { id: string },
    category: 'storage' | 'credentials' = 'storage',
    resourceId?: string,
  ) {
    const id = repository ? `repo:${repository.id}` : category;
    setVisitedResources((visited) => (visited.includes(id) ? visited : [...visited, id]));
    setResourcePage(id);
    setResourceTarget(resourceId ? { category, resourceId } : undefined);
    setSidebar(false);
  }
  const [workflowHidden, setWorkflowHidden] = useViewState('app.workflow-hidden', false, isBoolean);
  const [savedTabs, setSavedTabs] = useViewState('app.workflow-tabs', null, isWorkflowTabList);
  const [legacyClosedBoard] = useState(() => viewStorage.read('app.closed-board'));
  const workflowTabsId = useId();
  const workflowReopenId = `${workflowTabsId}-reopen`;
  const workflowAreaId = `${workflowTabsId}-area`;
  const closeSidebar = useCallback(() => setSidebar(false), [setSidebar]);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const boardIdRef = useRef('');
  const snapshotVersion = useRef(0);
  const savedRef = useRef(false);
  const refreshQueue = useRef<(() => Promise<void>) | null>(null);
  const board = workspace?.boards.find((b) => b.id === workspace.activeBoardId);
  const hasResourceCards = Boolean(board?.resourceCards?.length);
  const choosingResource = modal === 'add-resource';
  useEffect(() => {
    if ((!hasResourceCards && !choosingResource) || resourcePage !== null) return;
    const controller = new AbortController();
    void request<DevelopmentResourceView>('/development-resources', { signal: controller.signal })
      .then((view) => {
        if (controller.signal.aborted) return;
        setCardResources(view);
        setCardResourcesFailed(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) setCardResourcesFailed(true);
      });
    return () => controller.abort();
  }, [board?.id, hasResourceCards, choosingResource, resourcePage]);
  const [dock, setDock] = useViewState(board && dockKey(board.id), emptyDock, isInspectorState);
  useLayoutEffect(() => {
    const legacy = viewStorage.read('app.dock');
    if (!isInspectorState(legacy) || !legacy.boardId) return;
    if (!viewStorage.read(dockKey(legacy.boardId)))
      viewStorage.write(dockKey(legacy.boardId), legacy);
    viewStorage.write('app.dock', undefined);
  }, []);
  const boardClosed =
    savedTabs?.length === 0 || (savedTabs === null && !!board && legacyClosedBoard === board.id);
  const reopenTab = useCallback(
    (id: string) => {
      setSavedTabs((previous) => {
        if (previous?.includes(id)) return previous;
        const tabs =
          previous === null
            ? board && !boardClosed
              ? [board.id]
              : []
            : previous.filter((tab) => workspace?.boards.some((item) => item.id === tab));
        return tabs.includes(id) ? tabs : [...tabs, id];
      });
    },
    [board, boardClosed, setSavedTabs, workspace],
  );
  useLayoutEffect(() => {
    if (board) viewStorage.write('app.board', board.id);
  }, [board]);
  const openDetails = useCallback(
    (kind: InspectorItem['kind'], id: string, scope?: string) => {
      const boardId = scope || board?.id;
      if (boardId)
        updateDock(boardId, (previous) => openInspector(previous, boardId, { kind, id }));
    },
    [board?.id],
  );
  useEffect(() => {
    if (!board) return;
    const valid = [
      ...board.nodes.map((node) => `repository:${node.id}`),
      ...board.edges.map((edge) => `relation:${edge.id}`),
    ];
    queueMicrotask(() =>
      updateDock(board.id, (previous) => reconcileInspectors(previous, board.id, valid)),
    );
  }, [board]);
  useEffect(() => {
    if (!board) return;
    queueMicrotask(() => {
      if (selectedRepo && !board.nodes.some((node) => node.repoId === selectedRepo))
        setSelectedRepo(null);
      if (
        selectedEdge &&
        ![...board.edges, ...(board.connections ?? [])].some((edge) => edge.id === selectedEdge)
      )
        setSelectedEdge(null);
      const groupExists = board.groups?.some((group) => group.id === selectedGroup);
      if (selectedGroup && !groupExists) setSelectedGroup(null);
      const validIds = new Set([
        ...board.nodes.map((node) => node.id),
        ...(board.groups?.map((group) => group.id) ?? []),
        ...(board.notes?.map((note) => note.id) ?? []),
        ...(board.resourceCards?.map((card) => card.id) ?? []),
      ]);
      if (selectedIds.some((id) => !validIds.has(id)))
        setSelectedIds(selectedIds.filter((id) => validIds.has(id)));
      if (
        (modal === 'group-details' && !groupExists) ||
        (modal === 'note-details' && !board.notes?.some((note) => selectedIds.includes(note.id)))
      )
        setModal(null);
    });
  }, [
    board,
    modal,
    selectedRepo,
    selectedEdge,
    selectedGroup,
    selectedIds,
    setSelectedRepo,
    setSelectedEdge,
    setSelectedGroup,
    setSelectedIds,
  ]);
  useLayoutEffect(() => {
    boardIdRef.current = board?.id || '';
    savedRef.current = saveStatus === 'saved';
  }, [board?.id, saveStatus]);

  const notify = useCallback((text: NoticeMessage, isError = false) => {
    clearTimeout(noticeTimer.current);
    setNotice({ text, error: isError });
    if (!isError) noticeTimer.current = setTimeout(() => setNotice(null), 3500);
  }, []);

  const readSnapshot = useCallback(async () => {
    const id = boardIdRef.current;
    const version = snapshotVersion.current;
    if (!id || !savedRef.current) return;
    setRefreshing(true);
    try {
      const data = await api.snapshot(id);
      if (boardIdRef.current === id && snapshotVersion.current === version) setSnapshot(data);
    } catch (err) {
      notify(err as Error, true);
    } finally {
      setRefreshing(false);
    }
  }, [notify]);
  useEffect(() => {
    refreshQueue.current ??= createRefreshQueue(readSnapshot);
  }, [readSnapshot]);
  const refresh = useCallback(async () => {
    await refreshQueue.current?.();
  }, []);

  useEffect(() => {
    if (!board?.id || saveStatus !== 'saved') return;
    void refresh();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, 15000);
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [board?.id, workspace?.revision, saveStatus, refresh]);

  const openRepo = useCallback(
    (id: string, targetBoardId?: string, byNode = false, worktree = false) => {
      const targetBoard = targetBoardId
        ? workspace?.boards.find((b) => b.id === targetBoardId)
        : board;
      const node = byNode
        ? targetBoard?.nodes.find((n) => n.id === id)
        : (targetBoard?.nodes.find((n) => n.repoId === id && !n.ref) ??
          targetBoard?.nodes.find((n) => n.repoId === id));
      if (!targetBoard || !node) return;
      if (worktree) {
        const repo = workspace?.repositories.find((entry) => entry.id === node.repoId);
        if (!repo) return;
        viewStorage.write(
          `${viewKey(targetBoard.id, node.id, node.ref || 'HEAD', repo.path)}.tools`,
          'worktree',
        );
      }
      reopenTab(targetBoard.id);
      setSelectedRepo(node.repoId);
      setSelectedEdge(null);
      setSelectedGroup(null);
      openDetails('repository', node.id, targetBoardId);
      setSelectedIds(node ? [node.id] : []);
      const group = targetBoard?.groups?.find(
        (g) => g.collapsed && node && g.nodeIds.includes(node.id),
      );
      if (group)
        update((draft) => {
          const current = draft.boards.find((b) => b.id === targetBoard.id)!;
          current.groups!.find((g) => g.id === group.id)!.collapsed = false;
        });
    },
    [
      board,
      workspace,
      update,
      openDetails,
      reopenTab,
      setSelectedRepo,
      setSelectedEdge,
      setSelectedGroup,
      setSelectedIds,
    ],
  );
  const openEdge = useCallback(
    (id: string) => {
      setSelectedIds([]);
      setSelectedEdge(id);
      setSelectedRepo(null);
      setSelectedGroup(null);
      openDetails('relation', id);
    },
    [openDetails, setSelectedIds, setSelectedEdge, setSelectedRepo, setSelectedGroup],
  );
  const openGroup = useCallback(
    (id: string) => {
      if (board) reopenTab(board.id);
      setSelectedIds([id]);
      setSelectedRepo(null);
      setSelectedEdge(null);
      setSelectedGroup(id);
      setModal('group-details');
    },
    [board, reopenTab, setSelectedIds, setSelectedRepo, setSelectedEdge, setSelectedGroup],
  );
  const selectBackground = useCallback(() => {
    setSelectedIds([]);
    setSelectedRepo(null);
    setSelectedEdge(null);
    setSelectedGroup(null);
  }, [setSelectedIds, setSelectedRepo, setSelectedEdge, setSelectedGroup]);
  const clearSelection = useCallback(() => {
    setSelectedIds([]);
    setSelectedRepo(null);
    setSelectedEdge(null);
    setSelectedGroup(null);
  }, [setSelectedIds, setSelectedRepo, setSelectedEdge, setSelectedGroup]);
  const openNote = useCallback(
    (id: string) => {
      setSelectedIds([id]);
      setSelectedRepo(null);
      setSelectedEdge(null);
      setSelectedGroup(null);
      setModal('note-details');
    },
    [setSelectedIds, setSelectedRepo, setSelectedEdge, setSelectedGroup],
  );
  const historyAction = useCallback(
    (direction: 'undo' | 'redo') => {
      if (!board || board.layoutLocked) return;
      restore(direction, board.id);
      clearSelection();
    },
    [board, restore, clearSelection],
  );
  useEffect(() => {
    const handleHistory = (event: KeyboardEvent) => {
      if (
        modal ||
        boardClosed ||
        workflowHidden ||
        !(event.ctrlKey || event.metaKey) ||
        event.altKey ||
        (event.target instanceof HTMLElement &&
          event.target.closest('input,textarea,select,[contenteditable="true"],dialog'))
      )
        return;
      const key = event.key.toLowerCase();
      if (key !== 'z' && key !== 'y') return;
      event.preventDefault();
      historyAction(key === 'y' || event.shiftKey ? 'redo' : 'undo');
    };
    window.addEventListener('keydown', handleHistory);
    return () => window.removeEventListener('keydown', handleHistory);
  }, [modal, historyAction, boardClosed, workflowHidden]);

  function openRelation(draft?: Partial<FlowEdge>) {
    setRelationDraft(draft);
    setModal('relation');
  }
  function connect(connection: Connection) {
    if (connection.source && connection.target && connection.source !== connection.target) {
      if (
        [connection.source, connection.target].some((id) => board?.notes?.some((n) => n.id === id))
      ) {
        setConnectionDraft({
          source: connection.source,
          target: connection.target,
          sourcePort: connection.sourceHandle?.replace('source-', '') as PortSide,
          targetPort: connection.targetHandle?.replace('target-', '') as PortSide,
        });
        setModal('flow-connection');
        return;
      }
      openRelation({
        source: connection.source,
        target: connection.target,
        sourcePort: connection.sourceHandle?.replace('source-', '') as PortSide | undefined,
        targetPort: connection.targetHandle?.replace('target-', '') as PortSide | undefined,
      });
    }
  }

  function toggleGroup(id: string) {
    update((draft) => {
      const group = draft.boards.find((b) => b.id === board!.id)!.groups?.find((g) => g.id === id);
      if (group) group.collapsed = !group.collapsed;
    });
  }

  function createGroup() {
    setGroupDraft(undefined);
    setGroupMembers([]);
    setModal('group');
  }

  const [newCard, setNewCard] = useState<{
    repo: Repository;
    state: RepoState;
    displayName?: string;
  } | null>(null);

  function addRepository(repo: Repository, ref?: string, displayName?: string) {
    if (!board) return;
    if (board.nodes.some((n) => n.repoId === repo.id && n.ref === ref)) {
      notify({ key: 'board.duplicate' });
      return;
    }
    const nodeId = crypto.randomUUID();
    update((draft) => {
      if (!draft.repositories.some((item) => item.id === repo.id)) draft.repositories.push(repo);
      const current = draft.boards.find((b) => b.id === board.id)!;
      const n = current.nodes.length;
      current.nodes.push({
        id: nodeId,
        repoId: repo.id,
        ref,
        displayName,
        position: { x: 100 + (n % 3) * 480, y: 110 + Math.floor(n / 3) * 300 + (n % 2) * 60 },
      });
      delete current.viewport;
    });
    setSelectedIds([nodeId]);
    setSelectedRepo(repo.id);
    setSelectedEdge(null);
    setSelectedGroup(null);
    openDetails('repository', nodeId);
  }

  function addResourceCard(reference: DevelopmentResourceReference) {
    if (!board) return;
    const existing = board.resourceCards?.find(
      (card) => card.category === reference.category && card.resourceId === reference.resourceId,
    );
    const id = existing?.id ?? crypto.randomUUID();
    if (!existing) {
      if (board.layoutLocked || (board.resourceCards?.length ?? 0) >= 200) return;
      update((draft) => {
        const current = draft.boards.find((item) => item.id === board.id)!;
        const position = resourceCardPosition(current);
        (current.resourceCards ??= []).push({ ...reference, id, position });
        delete current.viewport;
      });
    }
    clearSelection();
    setSelectedIds([id]);
    reopenTab(board.id);
    setWorkflowHidden(false);
    setResourcePage(null);
  }

  if (!workspace || !board)
    return (
      <div className="boot-screen">
        <div className="boot-window-header">
          <DesktopWindowControls />
        </div>
        <button
          className="icon-button boot-preferences"
          aria-label={t('preferences.title')}
          onClick={() => setModal('preferences')}
        >
          <Palette size={20} />
        </button>
        {modal === 'preferences' && (
          <PreferencesDialog viewKey="app.preferences" onClose={() => setModal(null)} />
        )}
        <BrandLogo variant="full" className="boot-logo" />
        {error ? (
          <>
            <CircleAlert size={22} />
            <p role="alert">{error}</p>
            <button className="button" onClick={() => location.reload()}>
              {t('app.reconnect')}
            </button>
          </>
        ) : (
          <>
            <LoaderCircle className="spin" size={20} />
            <p>{t('app.opening')}</p>
          </>
        )}
      </div>
    );
  const visibleDock = dock.boardId === board.id ? dock : { ...emptyDock, boardId: board.id };
  const boardRepos = workspace.repositories.filter((r) =>
    board.nodes.some((n) => n.repoId === r.id),
  );

  const contextGroup = board.groups?.find((group) => group.id === selectedGroup);
  const contextNote = board.notes?.find((note) => selectedIds.includes(note.id));
  const contextCard =
    selectedIds.length === 1 ? board.nodes.find((node) => node.id === selectedIds[0]) : undefined;
  const contextEdge = board.edges.find((edge) => edge.id === selectedEdge);
  function removeSelection() {
    const ids = new Set(selectedIds);
    update((draft) => {
      const current = draft.boards.find((item) => item.id === board!.id)!;
      for (const node of canvasElements(current))
        if (ids.has(node.id)) removeNode(current, node.id);
      current.groups = current.groups?.filter((group) => !ids.has(group.id));
      if (selectedEdge) current.edges = current.edges.filter((edge) => edge.id !== selectedEdge);
      if (selectedEdge && current.connections)
        current.connections = current.connections.filter((edge) => edge.id !== selectedEdge);
    });
    clearSelection();
    requestAnimationFrame(() =>
      focusWithoutTooltip(document.querySelector<HTMLElement>('[data-details-trigger]')),
    );
  }

  const tabs = boardClosed
    ? []
    : (savedTabs ?? [board.id]).flatMap(
        (id) => workspace.boards.find((item) => item.id === id) ?? [],
      );
  if (!boardClosed && !tabs.some((item) => item.id === board.id)) tabs.push(board);
  const adjacentTab = (id: string) => {
    const index = tabs.findIndex((item) => item.id === id);
    return tabs[index + 1] ?? (index > 0 ? tabs[index - 1] : undefined);
  };
  function focusWorkflowTab(id: string) {
    requestAnimationFrame(() =>
      focusWithoutTooltip(document.getElementById(workflowTabId(workflowTabsId, id))),
    );
  }
  function switchWorkflow(id: string) {
    setResourcePage(null);
    if (id === board!.id) return;
    clearSelection();
    setSnapshot(null);
    selectBoard(id);
  }
  function closeWorkflow(id: string) {
    setSavedTabs(tabs.filter((item) => item.id !== id).map((item) => item.id));
    const next = id === board!.id ? adjacentTab(id) : board;
    if (next) {
      switchWorkflow(next.id);
      focusWorkflowTab(next.id);
    } else {
      requestAnimationFrame(() =>
        focusWithoutTooltip(
          document.getElementById(workflowReopenId) ??
            document.querySelector<HTMLElement>('[data-details-trigger]'),
        ),
      );
    }
  }
  function removeWorkflow() {
    if (!board || !workspace || workspace.boards.length <= 1 || saveStatus === 'failed') return;
    const next = adjacentTab(board.id)?.id;
    update((draft) => {
      draft.boards = draft.boards.filter((item) => item.id !== board.id);
      if (draft.activeBoardId === board.id) draft.activeBoardId = next ?? draft.boards[0].id;
    });
    const remaining = tabs.filter((item) => item.id !== board.id).map((item) => item.id);
    setSavedTabs(remaining.length ? remaining : null);
    clearSelection();
    viewStorage.write(dockKey(board.id), undefined);
    setSnapshot(null);
    setModal(null);
  }
  const statusbar = (
    <WorkspaceStatusbar
      board={board}
      repositories={workspace.repositories}
      saveStatus={saveStatus}
      refreshing={refreshing}
      checkedAt={snapshot?.checkedAt}
    />
  );
  const navigationControl = (
    <div className="navigation-edge mobile-only" inert={sidebar || undefined}>
      <button
        className="icon-button navigation-toggle mobile-only"
        aria-label={t('nav.open')}
        aria-expanded={sidebar}
        aria-controls="workspace-navigation"
        onClick={() => setSidebar(true)}
      >
        <Menu size={20} />
      </button>
    </div>
  );

  return (
    <div className="app-shell">
      {navigationControl}
      <WorkspaceNavigation
        viewKey={viewKey(board.id, 'navigation')}
        workspace={workspace}
        board={board}
        repositories={boardRepos}
        snapshot={snapshot}
        selectedRepo={selectedIds.length === 1 ? selectedIds[0] : null}
        selectedGroup={selectedGroup}
        onSelectGroup={(id) => {
          setResourcePage(null);
          openGroup(id);
        }}
        mobileOpen={sidebar}
        onMobileClose={closeSidebar}
        onSelectBoard={(id) => {
          reopenTab(id);
          switchWorkflow(id);
        }}
        onSelectRepo={(id) => {
          setResourcePage(null);
          openRepo(id, undefined, true);
        }}
        resourcesActive={resourcePage !== null}
        resourceCategory={
          resourcePage === 'credentials' ? 'credentials' : resourcePage !== null ? 'storage' : null
        }
        onResources={() => openResources()}
        onCredentials={() => openResources(undefined, 'credentials')}
        onRepositories={() => setModal('repositories')}
        onCreate={() => setModal('new-board')}
        workflowHidden={workflowHidden}
        workflowAreaId={workflowAreaId}
        onToggleWorkflow={() => setWorkflowHidden((hidden) => !hidden)}
        onPreferences={() => setModal('preferences')}
        onSettings={() => setModal('settings')}
        onHelp={() => setModal('help')}
      />
      <AssistantLauncher
        open={assistantOpen}
        onToggle={() => setAssistantOpen((saved) => !saved)}
      />
      <AssistantPanel
        board={boardClosed ? undefined : board}
        boardReady={saveStatus === 'saved'}
        onApplyBoard={(plan) => {
          if (
            boardClosed ||
            saveStatus !== 'saved' ||
            plan.boardId !== board.id ||
            Date.now() > Date.parse(plan.expiresAt)
          )
            return false;
          let applied = false;
          update((draft) => {
            const target = draft.boards.find((item) => item.id === plan.boardId);
            if (!target || target.layoutLocked || boardSignature(target) !== plan.baseline) return;
            try {
              Object.assign(target, applyBoardOperations(target, plan.operations));
              applied = true;
            } catch {
              /* Leave the entire board unchanged if the plan no longer validates. */
            }
          });
          return applied;
        }}
        repositories={workspace.repositories}
        initialRepositoryIds={[...new Set(board.nodes.map((node) => node.repoId))]}
        open={assistantOpen}
        onClose={() => setAssistantOpen(false)}
        onRefresh={refresh}
        settingsOpen={modal === 'settings'}
        onRepositories={() => setModal('repositories')}
        actionViewKey={(repo) => viewKey(board.id, repo.id, repo.path)}
      />
      <main
        className="main-workspace"
        aria-label={resourcePage === null ? board.name : t('developmentResources.mine')}
        inert={sidebar || undefined}
        tabIndex={-1}
        data-details-trigger
      >
        <WorkflowHeader
          boards={tabs}
          activeId={boardClosed ? undefined : board.id}
          id={workflowTabsId}
          onSelect={switchWorkflow}
          onClose={closeWorkflow}
          desktop
        />
        {issue && (
          <div className="global-error preference-warning" role="alert">
            <CircleAlert size={16} />
            <span>{t(`preferences.${issue}`)}</span>
            <button className="text-button" onClick={() => setModal('preferences')}>
              {t('preferences.title')}
            </button>
          </div>
        )}
        {viewIssue && (
          <div className="global-error preference-warning" role="status">
            <CircleAlert size={16} />
            <span>{t(`viewState.${viewIssue}`)}</span>
          </div>
        )}
        {error && (
          <div className="global-error" role="alert">
            <CircleAlert size={16} />
            <span>
              {error}
              {canRetrySave && <small className="save-recovery">{t('board.saveRecovery')}</small>}
            </span>
            {canRetrySave ? (
              <Button size="compact" onClick={retrySave}>
                {t('board.retrySave')}
              </Button>
            ) : (
              <button className="text-button" onClick={() => location.reload()}>
                {t('common.reload')}
              </button>
            )}
          </div>
        )}
        {visitedResources.map((id) => {
          const repository = id.startsWith('repo:')
            ? workspace.repositories.find((repo) => repo.id === id.slice(5) && !repo.archived)
            : undefined;
          if (id.startsWith('repo:') && !repository) return null;
          return (
            <DevelopmentResourcesPage
              key={id}
              repository={repository}
              category={id === 'credentials' ? 'credentials' : 'storage'}
              active={resourcePage === id}
              targetId={resourcePage === id ? resourceTarget?.resourceId : undefined}
              resourceCards={board.resourceCards}
              addBlocked={board.layoutLocked ? 'locked' : (board.resourceCards?.length ?? 0) >= 200 ? 'full' : undefined}
              onAddCard={addResourceCard}
              navigation={
                <Button size="compact" onClick={() => setResourcePage(null)}>
                  {t('developmentResources.back')}
                </Button>
              }
            />
          );
        })}
        <div
          className="workspace-body"
          data-workflow-hidden={workflowHidden}
          hidden={resourcePage !== null}
        >
          <section className="workflow-panel" id={workflowAreaId} hidden={workflowHidden}>
            {tabs
              .filter((item) => item.id !== board.id)
              .map((item) => (
                <div
                  key={item.id}
                  id={workflowPanelId(workflowTabsId, item.id)}
                  role="tabpanel"
                  aria-labelledby={workflowTabId(workflowTabsId, item.id)}
                  hidden
                />
              ))}
            <div
              className="workspace-canvas"
              hidden={boardClosed}
              role={boardClosed ? undefined : 'tabpanel'}
              id={workflowPanelId(workflowTabsId, board.id)}
              aria-labelledby={boardClosed ? undefined : workflowTabId(workflowTabsId, board.id)}
            >
              <div className="workspace-action-rail" role="group" aria-label={t('board.actions')}>
                <Tooltip content={t('board.add')}>
                  <button
                    className="icon-button primary"
                    aria-label={t('board.add')}
                    onClick={() => setModal('add')}
                  >
                    <Plus size={17} />
                  </button>
                </Tooltip>
                <Tooltip
                  detailed
                  content={
                    <>
                      <strong>{t('board.refreshTitle')}</strong>
                      <GitCommandPreview
                        commands={[statusArguments]}
                        when="read"
                        scope="workspace"
                      />
                    </>
                  }
                >
                  <button
                    className="icon-button"
                    aria-label={t('board.refresh')}
                    disabled={refreshing || saveStatus === 'saving'}
                    onClick={() => void refresh()}
                  >
                    <RefreshCw size={16} className={refreshing ? 'spin' : ''} />
                  </button>
                </Tooltip>
                <Tooltip content={t('board.connect')}>
                  <button
                    className="icon-button"
                    aria-label={t('board.connect')}
                    onClick={() => openRelation()}
                    disabled={board.nodes.length < 2}
                  >
                    <Link2 size={16} />
                  </button>
                </Tooltip>
                <Tooltip content={t('group.action')}>
                  <button
                    className="icon-button"
                    aria-label={t('group.action')}
                    onClick={createGroup}
                    disabled={!board.nodes.length}
                  >
                    <Group size={17} />
                  </button>
                </Tooltip>
                <IconButton
                  label={t('board.settings')}
                  aria-expanded={modal === 'board-details'}
                  aria-haspopup="dialog"
                  onClick={() => setModal('board-details')}
                >
                  <Settings2 size={17} />
                </IconButton>
                <span className="mobile-only">
                  <Tooltip content={t('preferences.title')}>
                    <button
                      className="icon-button"
                      aria-label={t('preferences.title')}
                      onClick={() => setModal('preferences')}
                    >
                      <Palette size={19} />
                    </button>
                  </Tooltip>
                </span>
              </div>
              <FlowCanvas
                key={board.id}
                board={board}
                repositories={workspace.repositories}
                snapshot={snapshot}
                selectedRepo={selectedRepo}
                selectedEdge={selectedEdge}
                selectedGroup={selectedGroup}
                selectedIds={selectedIds}
                relationsSaved={relationsSaved}
                onRefresh={refresh}
                onNotice={notify}
                onRepositoryState={(id, state) => {
                  if (boardIdRef.current !== board.id) return;
                  snapshotVersion.current++;
                  setSnapshot((previous) =>
                    previous
                      ? {
                          ...previous,
                          repositories: { ...previous.repositories, [id]: state },
                          relations: {},
                        }
                      : previous,
                  );
                }}
                onSelectRepo={(id) => openRepo(id, undefined, true)}
                onOpenResources={openResources}
                cardResources={cardResources}
                cardResourcesFailed={cardResourcesFailed}
                resourceCardsActive={resourcePage === null && !boardClosed && !workflowHidden}
                onOpenResourceCard={({ category, resourceId }) => openResources(undefined, category, resourceId)}
                onWorktree={(id) => openRepo(id, undefined, true, true)}
                onSelectEdge={openEdge}
                onSelectConnection={(id) => {
                  setSelectedIds([]);
                  setSelectedRepo(null);
                  setSelectedGroup(null);
                  setSelectedEdge(id);
                }}
                onEditConnection={(id) => {
                  setSelectedIds([]);
                  setSelectedRepo(null);
                  setSelectedGroup(null);
                  setSelectedEdge(id);
                  setConnectionDraft(board.connections?.find((c) => c.id === id));
                  setModal('flow-connection');
                }}
                onEditSelection={() => {
                  if (contextEdge) openRelation(contextEdge);
                  else if (contextGroup) openGroup(contextGroup.id);
                  else if (contextNote) openNote(contextNote.id);
                  else if (contextCard) setModal('card-ref');
                  else if (selectedEdge && board.connections?.some((c) => c.id === selectedEdge)) {
                    setConnectionDraft(board.connections.find((c) => c.id === selectedEdge));
                    setModal('flow-connection');
                  }
                }}
                onRemoveSelection={removeSelection}
                onSelectGroup={openGroup}
                onToggleGroup={toggleGroup}
                onSelection={(ids) => {
                  setSelectedIds(ids);
                  const id = ids.length === 1 ? ids[0] : null;
                  setSelectedRepo(board.nodes.find((n) => n.id === id)?.repoId || null);
                  setSelectedGroup(board.groups?.some((g) => g.id === id) ? id : null);
                  setSelectedEdge(null);
                }}
                onSelectNote={openNote}
                onAddNote={(position) => {
                  const id = crypto.randomUUID();
                  update((draft) => {
                    const current = draft.boards.find((b) => b.id === board.id)!;
                    current.notes ||= [];
                    current.notes.push({
                      id,
                      title: t('note.defaultTitle'),
                      text: '',
                      position: {
                        x: Math.max(-100000, Math.min(100000, position.x)),
                        y: Math.max(-100000, Math.min(100000, position.y)),
                      },
                    });
                  });
                  openNote(id);
                }}
                onAddStep={(position) => {
                  const id = crypto.randomUUID();
                  update((draft) => {
                    const current = draft.boards.find((b) => b.id === board.id)!;
                    current.notes ||= [];
                    current.notes.push({
                      id,
                      kind: 'process',
                      title: t('flowchart.process'),
                      summary: '',
                      text: '',
                      position: {
                        x: Math.max(-100000, Math.min(100000, position.x)),
                        y: Math.max(-100000, Math.min(100000, position.y)),
                      },
                    });
                  });
                  openNote(id);
                }}
                onLock={() =>
                  update((draft) => {
                    const current = draft.boards.find((b) => b.id === board.id)!;
                    current.layoutLocked = !current.layoutLocked;
                  })
                }
                canUndo={canUndo}
                canRedo={canRedo}
                onHistory={historyAction}
                onGroupSelection={(ids) => {
                  setGroupDraft(undefined);
                  setGroupMembers(ids.filter((id) => board.nodes.some((n) => n.id === id)));
                  setModal('group');
                }}
                onConnect={connect}
                onRoute={(id, points, ports) =>
                  update((draft) => {
                    const current = draft.boards.find((b) => b.id === board.id)!;
                    const next = editedRoute(current, id, points);
                    if (!next) return;
                    if ('kind' in next && points?.length && ports) Object.assign(next, ports);
                    if ('kind' in next)
                      current.edges = current.edges.map((e) => (e.id === id ? next : e));
                    else
                      current.connections = current.connections?.map((e) =>
                        e.id === id ? next : e,
                      );
                  })
                }
                onReconnect={(id, connection) =>
                  update((draft) => {
                    const current = draft.boards.find((b) => b.id === board.id)!;
                    const next = reconnectedFlowConnection(current, id, connection);
                    if (next)
                      current.connections = current.connections!.map((c) =>
                        c.id === id ? next : c,
                      );
                  })
                }
                onMove={(positions) =>
                  update((draft) => {
                    const current = draft.boards.find((b) => b.id === board.id)!;
                    if (current.layoutLocked) return;
                    for (const node of canvasElements(current))
                      if (positions[node.id]) node.position = positions[node.id];
                  })
                }
                onViewport={(viewport) => updateViewport(board.id, viewport)}
                onAdd={() => setModal('add')}
                onClear={selectBackground}
              />
            </div>
            {boardClosed && (
              <div className="workflow-panel-closed">
                <div className="workflow-panel-reopen">
                  <p>{t('board.panelClosed')}</p>
                  <Button
                    id={workflowReopenId}
                    onClick={() => {
                      reopenTab(board.id);
                      focusWorkflowTab(board.id);
                    }}
                  >
                    {t('board.reopen')}
                  </Button>
                </div>
              </div>
            )}
            {statusbar}
          </section>
          {!!visibleDock.items.length && (
            <InspectorDock
              key={board.id}
              viewKey={viewKey(board.id, 'dock')}
              state={visibleDock}
              width={visibleDock.width ?? preferences.inspectorWidth}
              onWidth={(width) => setDock((previous) => ({ ...previous, width }))}
              onActive={(active) =>
                setDock((previous) =>
                  previous.active === active ? previous : { ...previous, active },
                )
              }
              onClose={(key) => setDock((previous) => closeInspector(previous, key))}
            >
              {(item, close) => {
                const repositoryForCard = (cardId: string) => {
                  const card = board.nodes.find((node) => node.id === cardId);
                  const repo = workspace.repositories.find((entry) => entry.id === card?.repoId);
                  return repo && card?.displayName ? { ...repo, name: card.displayName } : repo;
                };
                const activeCard =
                  item.kind === 'repository'
                    ? board.nodes.find((node) => node.id === item.id)
                    : undefined;
                const activeRepo = activeCard && repositoryForCard(activeCard.id);
                const activeEdge =
                  item.kind === 'relation' ? board.edges.find((e) => e.id === item.id) : undefined;
                return (
                  <>
                    {activeRepo && activeCard && (
                      <RepositoryPanel
                        bottomNavigation
                        viewKey={viewKey(
                          board.id,
                          activeCard.id,
                          activeCard.ref || 'HEAD',
                          activeRepo.path,
                        )}
                        key={`${activeCard.id}:${activeCard.ref || 'HEAD'}`}
                        cardRef={activeCard.ref}
                        actionViewKey={viewKey(board.id, activeRepo.id, activeRepo.path)}
                        repo={activeRepo}
                        state={snapshot?.repositories[activeRepo.id]}
                        onClose={close}
                        onRefresh={refresh}
                        onState={(state) => {
                          if (boardIdRef.current !== board.id) return;
                          snapshotVersion.current++;
                          setSnapshot((previous) =>
                            previous
                              ? {
                                  ...previous,
                                  repositories: {
                                    ...previous.repositories,
                                    [activeRepo.id]: state,
                                  },
                                  relations: {},
                                }
                              : previous,
                          );
                        }}
                        onNotice={notify}
                        onAvatar={() => setAvatarRepositoryId(activeRepo.id)}
                        onFiles={() => setRepositoryFiles(activeRepo.id)}
                        onOpenResources={() => openResources(activeRepo)}
                        shortcutField={snapshot?.repositoryFields?.[activeRepo.id]}
                        avatarDisabled={saveStatus === 'failed'}
                      />
                    )}
                    {activeEdge && (
                      <RelationPanel
                        bottomNavigation
                        boardId={board.id}
                        viewKey={viewKey(board.id, activeEdge.id, 'relation')}
                        edge={{ ...activeEdge, ...relationRefs(activeEdge, board.nodes) }}
                        source={repositoryForCard(activeEdge.source)}
                        target={repositoryForCard(activeEdge.target)}
                        result={snapshot?.relations[activeEdge.id]}
                        onClose={close}
                      />
                    )}
                  </>
                );
              }}
            </InspectorDock>
          )}
        </div>
      </main>
      {modal === 'preferences' && (
        <PreferencesDialog viewKey="app.preferences" onClose={() => setModal(null)} />
      )}
      {modal === 'settings' && (
        <SettingsDialog
          key={board.id}
          onClose={() => setModal(null)}
          ai={{
            repositories: boardClosed ? [] : boardRepos,
            selectedRepo,
            canApply: !boardClosed && !board.layoutLocked && saveStatus !== 'failed',
            applyDiagram: (diagram) => {
              if (
                boardClosed ||
                board.layoutLocked ||
                saveStatus === 'failed' ||
                (board.notes?.length ?? 0) + diagram.nodes.length > 200 ||
                (board.connections?.length ?? 0) + diagram.edges.length > 600
              )
                return false;
                const occupied = canvasElements(board);
              const bottom = Math.max(-220, ...occupied.map((node) => node.position.y));
              const start = bottom + 300;
              if (start + diagram.nodes.length * 160 > 100000) return false;
              update((draft) => {
                const target = draft.boards.find((item) => item.id === board.id);
                if (!target || target.layoutLocked) return;
                const notes = diagram.nodes.map((node, index) => ({
                  ...node,
                  id: crypto.randomUUID(),
                  text: '',
                  position: { x: 80, y: start + index * 160 },
                }));
                (target.notes ??= []).push(...notes);
                (target.connections ??= []).push(
                  ...diagram.edges.map((edge) => ({
                    id: crypto.randomUUID(),
                    source: notes[edge.source].id,
                    target: notes[edge.target].id,
                    label: edge.label,
                  })),
                );
              });
              return true;
            },
          }}
        />
      )}
      {modal === 'board-details' && (
        <WorkflowSettingsDialog
          key={board.id}
          viewKey={viewKey(board.id, 'details')}
          board={board}
          onClose={() => setModal(null)}
          onGroup={openGroup}
          onRemove={workspace.boards.length > 1 ? removeWorkflow : undefined}
          removeDisabled={saveStatus === 'failed'}
          onSave={(details) => {
            update((draft) => {
              Object.assign(
                draft.boards.find((item) => item.id === board.id)!,
                details,
              );
            });
            setModal(null);
          }}
        />
      )}
      {modal === 'group-details' && contextGroup && (
        <GroupPanel
          viewKey={viewKey(board.id, contextGroup.id, 'details')}
          group={contextGroup}
          board={board}
          repositories={workspace.repositories}
          snapshot={snapshot}
          onClose={() => setModal(null)}
          onRepo={(id) => {
            setModal(null);
            openRepo(id, undefined, true);
          }}
          onToggle={() => toggleGroup(contextGroup.id)}
          onEdit={() => {
            setGroupDraft(contextGroup);
            setModal('group');
          }}
        />
      )}
      {modal === 'note-details' && contextNote && (
        <NotePanel
          key={contextNote.id}
          viewKey={viewKey(board.id, contextNote.id, 'details')}
          note={contextNote}
          onClose={() => setModal(null)}
          onSave={(fields) =>
            update((draft) => {
              Object.assign(
                draft.boards
                  .find((item) => item.id === board.id)!
                  .notes!.find((note) => note.id === contextNote.id)!,
                fields,
              );
            })
          }
        />
      )}
      {modal === 'flow-connection' && (
        <FlowConnectionDialog
          board={board}
          repositories={workspace.repositories}
          initial={connectionDraft}
          onClose={() => setModal(null)}
          onSave={(connection) =>
            update((draft) => {
              const current = draft.boards.find((b) => b.id === board.id)!;
              current.connections ||= [];
              const index = current.connections.findIndex((c) => c.id === connection.id);
              if (index < 0) current.connections.push(connection);
              else current.connections[index] = connection;
            })
          }
        />
      )}
      {modal === 'group' && (
        <GroupDialog
          board={board}
          repositories={workspace.repositories}
          initial={groupDraft}
          initialMemberIds={groupMembers}
          onClose={() => setModal(null)}
          onSave={(group) => {
            update((draft) =>
              saveGroup(
                draft.boards.find((b) => b.id === board.id)!,
                group,
              ),
            );
            setSelectedIds([group.id]);
            setSelectedGroup(group.id);
            setSelectedRepo(null);
            setSelectedEdge(null);
          }}
        />
      )}
      {modal === 'add' && (
        <AddRepositoryDialog
          existing={workspace.repositories}
          onAdd={addRepository}
          resourceAction={
            <Button size="compact" onClick={() => {
              setCardResourcesFailed(false);
              setModal('add-resource');
            }}>
              {t('developmentResources.addToBoard')}
            </Button>
          }
          onChooseCard={(repo, state, displayName) => {
            if (board.nodes.some((node) => node.repoId === repo.id))
              setNewCard({ repo, state, displayName });
            else addRepository(repo, undefined, displayName);
          }}
          onClose={() => setModal(null)}
        />
      )}
      {modal === 'add-resource' && (
        <Dialog title={t('developmentResources.addToBoard')} onClose={() => setModal(null)}>
          <div className="resource-picker">
            {cardResourcesFailed && <p role="alert">{t('developmentResources.cardLoadError')}</p>}
            {!cardResources && !cardResourcesFailed && <p role="status">{t('developmentResources.cardLoading')}</p>}
            {cardResources && (['storage', 'credentials'] as const).map((category) => {
              const items = category === 'storage' ? cardResources.resources : cardResources.credentials;
              return (
                <section key={category}>
                  <h3>{t(category === 'storage' ? 'developmentResources.bucketResources' : 'developmentResources.credentials')}</h3>
                  {items.length === 0 && <p className="muted">{t('developmentResources.noCardsToAdd')}</p>}
                  {items.map((item) => {
                    const existing = board.resourceCards?.some(
                      (card) => card.category === category && card.resourceId === item.id,
                    );
                    return (
                      <Button key={item.id} disabled={existing || board.layoutLocked || (board.resourceCards?.length ?? 0) >= 200 || saveStatus === 'failed'}
                        onClick={() => {
                          addResourceCard({ category, resourceId: item.id });
                          setModal(null);
                        }}>
                        {item.name}{existing && <span className="muted">{t('developmentResources.cardOnBoard')}</span>}
                      </Button>
                    );
                  })}
                </section>
              );
            })}
            {board.layoutLocked && <p>{t('developmentResources.cardLocked')}</p>}
            {(board.resourceCards?.length ?? 0) >= 200 && <p>{t('developmentResources.cardFull')}</p>}
          </div>
        </Dialog>
      )}
      {newCard && (
        <CardRefDialog
          state={newCard.state}
          initialName={newCard.displayName}
          used={
            new Set(
              board.nodes
                .filter((node) => node.repoId === newCard.repo.id)
                .map((node) => node.ref ?? ''),
            )
          }
          onSave={(ref, displayName) => {
            addRepository(newCard.repo, ref, displayName);
            setNewCard(null);
          }}
          onClose={() => setNewCard(null)}
        />
      )}
      {modal === 'card-ref' && contextCard && (
        <CardRefDialog
          state={snapshot?.repositories[contextCard.repoId]}
          initial={contextCard.ref}
          initialName={contextCard.displayName}
          used={
            new Set(
              board.nodes
                .filter((node) => node.id !== contextCard.id && node.repoId === contextCard.repoId)
                .map((node) => node.ref ?? ''),
            )
          }
          onSave={(ref, displayName) => {
            update((draft) => {
              const card = draft.boards
                .find((item) => item.id === board.id)!
                .nodes.find((node) => node.id === contextCard.id)!;
              card.ref = ref;
              card.displayName = displayName;
            });
            setModal(null);
          }}
          onClose={() => setModal(null)}
        />
      )}
      {modal === 'relation' && (
        <RelationDialog
          board={board}
          repositories={workspace.repositories}
          initial={relationDraft}
          onSave={(edge) => {
            update((draft) => {
              const current = draft.boards.find((b) => b.id === board.id)!;
              const index = current.edges.findIndex((e) => e.id === edge.id);
              if (index < 0) current.edges.push(edge);
              else current.edges[index] = edge;
            });
            openEdge(edge.id);
          }}
          onClose={() => setModal(null)}
        />
      )}
      {modal === 'new-board' && (
        <TextDialog
          title={t('nav.newBoard')}
          label={t('board.name')}
          onSubmit={(name) => {
            if (saveStatus === 'failed') return;
            const id = crypto.randomUUID();
            update((draft) => {
              draft.boards.push({ id, name, description: '', nodes: [], edges: [] });
              draft.activeBoardId = id;
            });
            clearSelection();
            reopenTab(id);
          }}
          onClose={() => setModal(null)}
        />
      )}
      {modal === 'help' && (
        <Dialog
          viewKey="app.help"
          title={t('help.title')}
          onClose={() => setModal(null)}
          headerActions={
            <Button
              size="compact"
              icon={<GraduationCap size={17} />}
              onClick={() => setLearningOpen(true)}
            >
              {t('learning.open')}
            </Button>
          }
        >
          <div className="dialog-body help-content">
            <div className="brand-wordmark">
              <BrandLogo variant="full" className="help-logo" />
              <span>{t('help.tagline')}</span>
            </div>
            <p>{t('help.intro')}</p>
            <h3>{t('help.board')}</h3>
            <p>{t('help.boardHelp')}</p>
            <h3>{t('help.tools')}</h3>
            <p>{t('help.toolsHelp')}</p>
            <h3>{t('help.state')}</h3>
            <p>{t('help.stateHelp')}</p>
            <h3>{t('help.local')}</h3>
            <p>{t('help.localHelp')}</p>
          </div>
        </Dialog>
      )}
      {learningOpen && (
        <GitLearningDialog viewKey="learning" onClose={() => setLearningOpen(false)} />
      )}
      {modal === 'repositories' && (
        <RepositoryIndex
          repositories={workspace.repositories}
          used={new Set(workspace.boards.flatMap((item) => item.nodes.map((node) => node.repoId)))}
          readOnly={saveStatus === 'failed'}
          canAddToBoard={!board.layoutLocked && board.nodes.length < 200}
          onClose={() => setModal(null)}
          onRegister={(repo) =>
            update((draft) => {
              if (
                !draft.repositories.some(
                  (item) => item.path.toLowerCase() === repo.path.toLowerCase(),
                )
              )
                draft.repositories.push(repo);
            })
          }
          onEdit={(changes) =>
            update((draft) => {
              const repo = draft.repositories.find((item) => item.id === changes.id);
              if (!repo) return;
              repo.name = changes.name;
              if (changes.archived) repo.archived = true;
              else delete repo.archived;
              if (changes.logoPath) repo.logoPath = changes.logoPath;
              else delete repo.logoPath;
            })
          }
          onRemove={(id) =>
            update((draft) => {
              for (const item of draft.boards) {
                for (const node of item.nodes.filter((node) => node.repoId === id))
                  removeNode(item, node.id);
              }
              draft.repositories = draft.repositories.filter((item) => item.id !== id);
            })
          }
          onOpen={(repo) => {
            const found = [board, ...workspace.boards].find((item) =>
              item.nodes.some((node) => node.repoId === repo.id),
            );
            if (found) {
              switchWorkflow(found.id);
              openRepo(repo.id, found.id);
            } else {
              if (board.layoutLocked) return;
              reopenTab(board.id);
              addRepository(repo);
            }
            setModal(null);
          }}
        />
      )}
      {avatarRepositoryId &&
        workspace.repositories.find((repo) => repo.id === avatarRepositoryId) && (
          <RepositoryAvatarDialog
            key={avatarRepositoryId}
            repo={workspace.repositories.find((repo) => repo.id === avatarRepositoryId)!}
            disabled={saveStatus === 'failed'}
            onClose={() => setAvatarRepositoryId(null)}
            onSave={(logoPath) =>
              update((draft) => {
                const repo = draft.repositories.find((item) => item.id === avatarRepositoryId);
                if (repo) {
                  if (logoPath) repo.logoPath = logoPath;
                  else delete repo.logoPath;
                }
              })
            }
          />
        )}
      {repositoryFiles &&
        workspace.repositories
          .filter((repo) => repo.id === repositoryFiles && !repo.archived)
          .map((repo) => (
            <RepositoryFilesDialog
              key={`${repo.id}:${repo.path}`}
              repo={repo}
              onClose={() => setRepositoryFiles(null)}
              onSaved={() => {
                void refresh();
                notify({ key: 'repositoryFiles.saved' });
              }}
              onShortcut={
                saveStatus === 'failed'
                  ? undefined
                  : (shortcut) =>
                      update((draft) => {
                        const target = draft.repositories.find(
                          (item) => item.id === repo.id && item.path === repo.path,
                        );
                        if (target) {
                          if (shortcut) target.shortcut = shortcut;
                          else delete target.shortcut;
                        }
                      })
              }
            />
          ))}
      {notice && (
        <div
          className={`toast ${notice.error ? 'toast-error' : ''}`}
          role={notice.error ? 'alert' : 'status'}
        >
          {notice.error ? <CircleAlert size={17} /> : <Check size={17} />}
          <span>{formatNotice(notice.text)}</span>
          <button
            className="icon-button small"
            aria-label={t('common.dismiss')}
            onClick={() => setNotice(null)}
          >
            <X size={15} />
          </button>
        </div>
      )}
    </div>
  );
}
