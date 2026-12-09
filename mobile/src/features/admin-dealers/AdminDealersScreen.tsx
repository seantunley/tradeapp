import { View } from "react-native";
import { DealerApplications } from "./DealerApplications";
import Archive from "lucide-react-native/icons/archive";
import Plus from "lucide-react-native/icons/plus";
import { useDealers } from "@/src/features/dealers/useDealers";
import { DealersBody } from "@/src/features/dealers/sections/DealersBody";
import { AdminPage, Button, PageHeader } from "@/src/features/admin-shell/ui";

/** Dealers inside the admin cockpit: the shared page header instead of the app screen's back arrow and logo. */
export default function AdminDealersScreen() {
  const view = useDealers();
  const { dealers, archivedCount, activeCount, suspendedCount, showArchived, setShowArchived, setLoading } = view;
  const registered = dealers.length - archivedCount;
  const summary = [
    `${registered} ${registered === 1 ? "dealer" : "dealers"}`,
    `${activeCount} active`,
    suspendedCount ? `${suspendedCount} suspended` : null,
    showArchived && archivedCount ? `${archivedCount} archived` : null,
  ]
    .filter(Boolean)
    .join(", ");
  const newDealership = () => {
    view.setNewDealershipError(null);
    view.setNewDealershipForm({
      name: "",
      address: "",
      company_reg_no: "",
      vat_no: "",
      accounts_contact_name: "",
      accounts_contact_phone: "",
      accounts_contact_email: "",
    });
    view.setCreatingDealership(true);
  };
  return (
    <AdminPage testID="admin-dealers">
      <PageHeader
        title="Dealers"
        description={summary + ". Open a dealer to see its users, invite someone or switch it off."}
        actions={
          <>
            <Button
              testID="dealers-toggle-archived"
              icon={Archive}
              label={showArchived ? "Hide archived" : "Show archived"}
              onPress={() => {
                setLoading(true);
                setShowArchived((v) => !v);
              }}
            />
            <Button
              testID="dealers-new-dealership-btn"
              icon={Plus}
              label="New dealer"
              variant="primary"
              onPress={newDealership}
            />
          </>
        }
      />
      <DealerApplications />
      <View style={{ flex: 1, marginHorizontal: -16 }}>
        <DealersBody view={view} />
      </View>
    </AdminPage>
  );
}
