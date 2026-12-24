import { useParams } from "react-router-dom";
import { isRecordId } from "@/lib/record-id";
import Quotes from "@/pages/Quotes";
import QuoteView from "@/pages/QuoteView";

export default function QuoteRoute() {
  const { id } = useParams<{ id: string }>();
  // Its own page each: a quote and its pro forma invoice link to each other.
  if (isRecordId(id)) return <QuoteView key={id} />;
  return <Quotes />;
}
