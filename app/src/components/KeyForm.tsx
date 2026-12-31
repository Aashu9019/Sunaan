import { useState } from 'react';
import { StyleSheet, Text, TextInput } from 'react-native';
import { unlock } from '../lib/server';
import { c } from '../theme';
import { Glass, Tap } from './ui';

export default function KeyForm({ title }: { title: string }) {
  const [key, setKey] = useState('');
  const [bad, setBad] = useState(false);
  const submit = async () => {
    if (!(await unlock(key))) setBad(true);
  };
  return (
    <Glass strong radius={28} style={{ padding: 24, gap: 14, alignItems: 'center' }}>
      <Text style={{ color: c.text, fontSize: 30, fontWeight: '800', letterSpacing: -0.6 }}>{title}</Text>
      <TextInput
        value={key}
        onChangeText={(t) => {
          setKey(t);
          setBad(false);
        }}
        onSubmitEditing={submit}
        placeholder="Group key"
        placeholderTextColor={c.muted}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        style={[st.field, bad && { borderColor: c.danger }]}
      />
      <Tap onPress={submit} style={st.enter}>
        <Text style={{ color: c.accentInk, fontWeight: '800', fontSize: 16 }}>Enter</Text>
      </Tap>
    </Glass>
  );
}

const st = StyleSheet.create({
  field: { width: '100%', height: 50, borderRadius: 14, paddingHorizontal: 15, color: c.text, fontSize: 16, backgroundColor: c.fill, borderWidth: 1, borderColor: 'transparent' },
  enter: { width: '100%', height: 48, borderRadius: 99, backgroundColor: c.accent, alignItems: 'center', justifyContent: 'center' },
});
