import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';

export const colors = {
  bg: '#f4f5f7',
  card: '#ffffff',
  border: '#e2e4e9',
  text: '#15171c',
  muted: '#6b7280',
  primary: '#2563eb',
  primaryText: '#ffffff',
  danger: '#dc2626',
  warn: '#d97706',
  success: '#16a34a',
  code: '#f1f3f6',
};

export function Section({
  step,
  title,
  subtitle,
  right,
  initiallyOpen = true,
  children,
}: {
  step: number;
  title: string;
  subtitle?: string;
  right?: ReactNode;
  initiallyOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <View style={styles.section}>
      <Pressable onPress={() => setOpen((o) => !o)} style={styles.sectionHeader} accessibilityRole="button">
        <View style={styles.stepBadge}>
          <Text style={styles.stepText}>{step}</Text>
        </View>
        <View style={styles.flex}>
          <Text style={styles.sectionTitle}>{title}</Text>
          {subtitle ? <Text style={styles.muted}>{subtitle}</Text> : null}
        </View>
        {right}
        <Text style={styles.chevron}>{open ? '▾' : '▸'}</Text>
      </Pressable>
      {open ? <View style={styles.sectionBody}>{children}</View> : null}
    </View>
  );
}

export function Button({
  title,
  onPress,
  variant = 'primary',
  disabled,
  small,
}: {
  title: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'danger';
  disabled?: boolean;
  small?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      style={({ pressed }) => [
        styles.button,
        small && styles.buttonSmall,
        variant === 'secondary' && styles.buttonSecondary,
        variant === 'danger' && styles.buttonDanger,
        (disabled || pressed) && { opacity: disabled ? 0.4 : 0.7 },
      ]}>
      <Text style={[styles.buttonText, small && styles.buttonTextSmall, variant === 'secondary' && styles.buttonTextSecondary]}>
        {title}
      </Text>
    </Pressable>
  );
}

export function Segmented<T extends string | number>({
  options,
  value,
  onChange,
}: {
  options: { label: string; value: T }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <View style={styles.segmented}>
      {options.map((o) => (
        <Pressable
          key={String(o.value)}
          onPress={() => onChange(o.value)}
          style={[styles.segment, o.value === value && styles.segmentActive]}>
          <Text style={[styles.segmentText, o.value === value && styles.segmentTextActive]}>{o.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function Toggle({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <Pressable onPress={() => onChange(!value)} style={styles.toggle} accessibilityRole="checkbox" accessibilityState={{ checked: value }}>
      <View style={[styles.checkbox, value && styles.checkboxOn]}>{value ? <Text style={styles.checkmark}>✓</Text> : null}</View>
      <Text style={styles.text}>{label}</Text>
    </Pressable>
  );
}

export function Field({ label, ...props }: TextInputProps & { label?: string }) {
  return (
    <View style={styles.field}>
      {label ? <Text style={styles.label}>{label}</Text> : null}
      <TextInput
        placeholderTextColor={colors.muted}
        autoCapitalize="none"
        autoCorrect={false}
        {...props}
        style={[styles.input, props.style]}
      />
    </View>
  );
}

export function Badge({ label, color = colors.muted }: { label: string; color?: string }) {
  return (
    <View style={[styles.badge, { borderColor: color }]}>
      <Text style={[styles.badgeText, { color }]}>{label}</Text>
    </View>
  );
}

export function KeyValue({ k, v }: { k: string; v: ReactNode }) {
  return (
    <View style={styles.kv}>
      <Text style={styles.kvKey}>{k}</Text>
      <Text style={styles.kvValue} selectable>
        {v}
      </Text>
    </View>
  );
}

export function Row({ children, wrap = true }: { children: ReactNode; wrap?: boolean }) {
  return <View style={[styles.row, wrap && styles.wrap]}>{children}</View>;
}

export const styles = StyleSheet.create({
  flex: { flex: 1 },
  text: { color: colors.text, fontSize: 14 },
  muted: { color: colors.muted, fontSize: 12 },
  mono: { fontFamily: 'monospace', fontSize: 12, color: colors.text },
  label: { color: colors.muted, fontSize: 12, marginBottom: 4, fontWeight: '600' },
  subheading: { color: colors.text, fontSize: 13, fontWeight: '700', marginTop: 4 },
  section: {
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    marginBottom: 12,
    overflow: 'hidden',
  },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', padding: 14, gap: 10 },
  sectionTitle: { fontSize: 16, fontWeight: '700', color: colors.text },
  sectionBody: { paddingHorizontal: 14, paddingBottom: 14, gap: 10 },
  stepBadge: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepText: { color: colors.primaryText, fontWeight: '700', fontSize: 13 },
  chevron: { color: colors.muted, fontSize: 16 },
  button: {
    backgroundColor: colors.primary,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 8,
    alignItems: 'center',
  },
  buttonSmall: { paddingHorizontal: 10, paddingVertical: 6 },
  buttonSecondary: { backgroundColor: colors.code, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  buttonDanger: { backgroundColor: colors.danger },
  buttonText: { color: colors.primaryText, fontWeight: '600', fontSize: 14 },
  buttonTextSmall: { fontSize: 12 },
  buttonTextSecondary: { color: colors.text },
  segmented: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  segment: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  segmentActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  segmentText: { fontSize: 12, color: colors.text },
  segmentTextActive: { color: colors.primaryText, fontWeight: '600' },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 },
  checkbox: {
    width: 20,
    height: 20,
    borderRadius: 4,
    borderWidth: 1.5,
    borderColor: colors.muted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  checkmark: { color: colors.primaryText, fontSize: 13, fontWeight: '700' },
  field: { gap: 2 },
  input: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 14,
    color: colors.text,
    backgroundColor: colors.card,
  },
  badge: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2, alignSelf: 'flex-start' },
  badgeText: { fontSize: 11, fontWeight: '600' },
  kv: { flexDirection: 'row', gap: 8 },
  kvKey: { color: colors.muted, fontSize: 12, width: 110 },
  kvValue: { color: colors.text, fontSize: 12, flex: 1, fontFamily: 'monospace' },
  row: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  wrap: { flexWrap: 'wrap' },
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: 10,
    padding: 10,
    gap: 6,
    backgroundColor: colors.card,
  },
  codeBlock: { backgroundColor: colors.code, borderRadius: 6, padding: 8, gap: 2 },
});
