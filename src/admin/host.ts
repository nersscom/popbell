/**
 * What the script of an add-on may import. It gets these from the running console, because a second copy of preact or of
 * the signals would not work together with the first one. A name that is missing here fails when the add-on is built.
 */
export { computed, effect, signal } from '@preact/signals';
export { Fragment } from 'preact';
export { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
export { jsx, jsxs } from 'preact/jsx-runtime';
export { describeError, t } from './i18n/index.ts';
export { api, RequestError, request } from './lib/api.ts';
export { formatDateTime, formatDay, formatNumber, formatPercent, formatRelative } from './lib/format.ts';
export { useAction, useDirty, useForm, useLoad } from './lib/hooks.ts';
export { confirmDiscard } from './lib/leave.ts';
export { navigate, route, sitePath } from './lib/router.ts';
export { ask, can, lang, me, setMe, store, stored, toast } from './lib/store.ts';
export { AnswerText, plainAnswer } from './ui/Answer.tsx';
export {
  Button,
  Empty,
  ErrorNotice,
  IconButton,
  LinkButton,
  Notice,
  PageHead,
  Segmented,
  Skeleton,
} from './ui/basics.tsx';
export { AreaField, Choice, LinesField, SelectField, Switch, SwitchField, TextField } from './ui/fields.tsx';
export { Icon } from './ui/Icon.tsx';
export { Dialog } from './ui/overlays.tsx';
