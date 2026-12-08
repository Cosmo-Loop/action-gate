/**
 * The Studio's shared components — import from here.
 *
 *   Layout      ScreenHeader · Panel · Stat · ListRow · Splitter (the divider a person drags to resize the panel after it)
 *   Actions     Button (primary · secondary · decide · review · ghost · danger; sm, icon, pressed, loading) ·
 *               ScreenLink (the way to another screen: "Open in Nodes", "Open in Graph", "Review in Nodes")
 *   Labels      Tag · KindTag · Ref · StatusPill · Need · StatusDot · GradeGlyph · GradeBadge · PartitionChip ·
 *               MidEllipsis (a long id cut in the middle, a title "A › B › C" that keeps its last part)
 *   Forms       Input · Textarea · Select · Checkbox · FieldMessage · ModelSelect
 *   States      Empty · Loading · Skeleton · Notice · Note · ErrorBoundary
 *   The gate    VerdictBadge · GateChecks · GateStrip · ClaimBody · ClaimRow · Cites · AnswerClaims
 *   A person    ConfirmCard · GuardNotice · Seal (who decided, and when) · useCardFocus (a card keeps the focus when
 *               its state changes)
 *   A turn      TurnView · LaneHeads · LanesExplained
 *   Shell       ThemeControl · Icon
 *   Motion      useEntrance (an entrance that plays once, for something that arrived with an event)
 *
 * Styles: src/styles/components.css (and agent.css for the lanes); tokens: src/styles/tokens.css.
 * A few things are classes rather than components: `tbl` on a <table> (`is-sel` on the chosen <tr>, `num` on a numeric
 * cell), `well` on a block of preformatted text, `chip` on a small filter toggle, `lbl` on an uppercase label, `mono`,
 * `lane-t` on the title of a gate block or a lane (20 px, the verb in a <b>), `nb` on a word that must not break.
 */
export { Icon, ICON_NAMES, type IconName } from './Icon';
export { Button, type ButtonProps, type ButtonVariant } from './Button';
export { ScreenLink, screenLinkLabel, type LinkedScreen } from './ScreenLink';
export { MidEllipsis } from './MidEllipsis';
export { Splitter, SPLIT_SHARE, type SplitterProps } from './Splitter';
export { Seal } from './Seal';
export { ModelSelect, modelGroups, type ModelGroup } from './ModelSelect';
export { useCardFocus, mayTakeFocus } from './useCardFocus';
export { Tag, KindTag, Ref, StatusPill, Need, type TagTone, type StatusTone } from './Tag';
export { StatusDot, type DotState } from './StatusDot';
export { GradeGlyph, GradeBadge, GRADES, GRADE_LABEL, GRADE_HOW, type GradeName } from './Grade';
export { PartitionChip } from './PartitionChip';
export { Input, Textarea, Select, Checkbox, FieldMessage, type InputProps, type SelectProps, type TextareaProps } from './Field';
export { Panel, ScreenHeader, Stat, ListRow } from './Panel';
export { Empty, Loading, Skeleton, Notice, Note } from './States';
export { VerdictBadge, GateChecks, GateStrip, VERDICT_LABEL, type Verdict } from './Verdict';
export { ClaimBody, ClaimRow, Cites, FALLBACK_NOTE, type ClaimKind } from './Claim';
export { AnswerClaims, type Claim, type Dropped } from './AnswerClaims';
export { ConfirmCard, CARD_STATUS, CONFIRM_LABEL, type CardState, type ConfirmCardProps } from './ConfirmCard';
export { GuardNotice, turnNotes, pendingFacts, pendingRows, type PendingRow } from './GuardNotice';
export { TurnView, LaneHeads, LanesExplained, turnStatus, type TurnViewProps } from './TurnView';
export { ThemeControl } from './ThemeControl';
export { useEntrance } from './useEntrance';
export { ErrorBoundary } from './ErrorBoundary';
export { fmtTime, fmtDT, IcPlay, IcRotate, IcEye, IcStop } from './ui';
