import DealerPhotosModal from "@/src/components/DealerPhotosModal";
import EditDealershipDetailsModal from "@/src/components/EditDealershipDetailsModal";
import { EditDealerModal } from "@/src/features/dealers/EditDealerModal";
import type { DealersVM } from "@/src/features/dealers/useDealers";
import { CreateDealershipModal } from "./CreateDealershipModal";
import { DealerList } from "./DealerList";
import { InviteUserModal } from "./InviteUserModal";

/** The dealer list and every dealer modal: shared by the app's Dealers screen and the admin cockpit's. */
export function DealersBody({ view }: { view: DealersVM }) {
  const {
    load,
    showArchived,
    editing,
    setEditing,
    setDealers,
    editingDealership,
    setEditingDealership,
    photoTarget,
    setPhotoTarget,
  } = view;
  return (
    <>
      <DealerList view={view} />

      <EditDealerModal
        dealer={editing}
        onClose={() => setEditing(null)}
        onSaved={(fresh) => {
          setDealers((prev) => prev.map((d) => (d.id === fresh.id ? { ...d, ...fresh } : d)));
          setEditing(null);
        }}
      />

      {/* Edit DEALERSHIP details (name, address, VAT, accounts contact).
          Reused shared component — same modal shown in the Billing
          Cockpit. */}
      <EditDealershipDetailsModal
        open={!!editingDealership}
        onClose={() => setEditingDealership(null)}
        dealership={editingDealership ? { id: editingDealership.id, name: editingDealership.name } : null}
        onSaved={() => {
          load(showArchived);
        }}
      />

      {/* Add-user-to-existing-dealership modal (admin only). All users of a
          dealership are equal — they share submissions & billing. */}
      <InviteUserModal view={view} />

      {/* Create-new-dealership modal — admin-only quick onboarding. On success
          we immediately open the Add-User modal for the freshly-created
          dealership so the whole "new dealership + first user" flow feels
          like a single step. */}
      <CreateDealershipModal view={view} />

      <DealerPhotosModal
        dealer={
          photoTarget
            ? {
                id: photoTarget.id,
                name: `${photoTarget.dealer_info.first_name} ${photoTarget.dealer_info.last_name}`,
                profile_pic: photoTarget.profile_pic,
                cover_photo: photoTarget.cover_photo,
              }
            : null
        }
        onClose={() => setPhotoTarget(null)}
        onSaved={(fresh) => {
          setDealers((prev) =>
            prev.map((d) =>
              d.id === fresh.id ? { ...d, profile_pic: fresh.profile_pic, cover_photo: fresh.cover_photo } : d,
            ),
          );
          setPhotoTarget(null);
        }}
      />
    </>
  );
}
