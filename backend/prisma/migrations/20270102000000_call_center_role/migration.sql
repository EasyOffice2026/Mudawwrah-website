-- The call centre account: the support inbox, complaints and a view-only order list. Only an added role value;
-- nothing existing changes and no rows are touched.
ALTER TYPE "Role" ADD VALUE 'CALL_CENTER';
