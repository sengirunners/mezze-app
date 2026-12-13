import { useNavigation } from "@react-navigation/native";
import { T, useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { SettingsLegalDocumentRouteScreen } from "./components/SettingsLegalDocumentRouteScreen";
import { HAS_LEGAL_DOCUMENTS, LEGAL_URL } from "./lib/legal-document-url";

function NoLegalDocuments() {
  const navigation = useNavigation();
  const gt = useGT();
  return (
    <View className="flex-1 bg-sheet">
      <SheetHeader
        title={gt({ context: "legal documents page title" })`Legal`}
        accessibilityLabel={gt`Close legal`}
        onClose={() => navigation.goBack()}
      />
      <View className="flex-1 items-center justify-center px-8">
        <Text className="text-center text-sm leading-normal text-foreground-muted">
          <T>This app build has no legal pages.</T>
        </Text>
      </View>
    </View>
  );
}

export function SettingsLegalRouteScreen() {
  const gt = useGT();
  if (!HAS_LEGAL_DOCUMENTS) return <NoLegalDocuments />;
  return (
    <SettingsLegalDocumentRouteScreen
      documentName={gt({ context: "legal documents page title" })`Legal`}
      documentUrl={LEGAL_URL}
    />
  );
}
