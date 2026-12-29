import React, { useEffect, useState } from 'react';
import { useT } from '../../i18n';
import { GuideCard, type GuideListRow } from './GuideCard';
import { guideOn, useGuide } from './useGuide';


export const SettingsGuide: React.FC = () => {
  const tr = useT();
  const { state, justDone, dispatch } = useGuide();
  const onSurface = guideOn(state, 'surface');
  const onKeys = guideOn(state, 'keys');

  // Step 14 (own keys): tick each setting as it is saved.
  const [setup, setSetup] = useState({ ai: false, stt: false, retrieval: false });
  useEffect(() => {
    if (!onKeys) return;
    let alive = true;
    const read = () => {
      const api = window.electronAPI;
      void Promise.all([
        api?.getStoredCredentials?.().catch(() => undefined),
        api?.getSttProvider?.().catch(() => 'none'),
        api?.getEmbeddingStatus?.().catch(() => undefined),
      ]).then(([creds, stt, retrieval]) => {
        if (!alive) return;
        setSetup({
          ai: !!creds?.hasOwnAiKey,
          // 'natively' is the Natively key's own speech-to-text, not one of theirs.
          stt: !!stt && stt !== 'none' && stt !== 'natively',
          retrieval: !!retrieval?.active?.configured,
        });
      });
    };
    read();
    const off = window.electronAPI?.onCredentialsChanged?.(read);
    const timer = setInterval(read, 4000);
    return () => { alive = false; off?.(); clearInterval(timer); };
  }, [onKeys]);

  const skip = () => dispatch({ type: 'skip' });

  // Step 7: picking Notepad on the switch moves the guide (main hears the
  // setting change itself: firstRunGuideStore guideSurfaceSet).
  if (onSurface) {
    return (
      <GuideCard
        anchor='[data-guide="surface-switch"]'
        width={320}
        stepId="surface"
        title={tr('Now try the notepad.')}
        body={tr('Pick Notepad. Your next meeting opens there: write while you talk, and Ask with recipes.')}
        waiting={tr('Waiting for you')}
        done={justDone}
        onSkip={skip}
      />
    );
  }

  if (onKeys) {
    const rows: GuideListRow[] = [];
    const firstTodo = !setup.ai ? 'ai' : !setup.stt ? 'stt' : !setup.retrieval ? 'retrieval' : null;
    const row = (key: 'ai' | 'stt' | 'retrieval', label: string, hint: string): GuideListRow =>
      [label, setup[key] ? 'done' : firstTodo === key ? 'now' : 'todo', setup[key] ? undefined : hint];
    rows.push(row('ai', tr('AI provider'), tr('Paste a key')));
    rows.push(row('stt', tr('Speech-to-text'), tr('Pick one')));
    rows.push(row('retrieval', tr('Retrieval'), tr('Optional')));
    return (
      <GuideCard
        anchor='[data-guide="nav-ai-providers"]'
        width={320}
        dx={60}
        stepId="keys"
        title={tr('Set up Natively your way.')}
        body={tr('An AI provider is all you need. Speech-to-text and retrieval make it better.')}
        list={rows}
        action={{ label: tr('Done'), onClick: () => dispatch({ type: 'keys_done' }), disabled: !setup.ai }}
        done={justDone}
        onSkip={skip}
      />
    );
  }

  return null;
};
