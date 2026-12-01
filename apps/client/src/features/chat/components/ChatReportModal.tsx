import React, { useState } from 'react';

interface ChatReportModalProps {
  onClose: () => void;
  onSubmit: (reason: string, details?: string) => void;
}

export const ChatReportModal: React.FC<ChatReportModalProps> = ({ onClose, onSubmit }) => {
  const [reportReason, setReportReason] = useState('SPAM_OR_FRAUD');
  const [reportDetails, setReportDetails] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSubmit(reportReason, reportDetails);
  };

  return (
    <div className="absolute inset-0 bg-black/50 z-40 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl max-w-sm w-full p-5 space-y-4 shadow-xl">
        <h3 className="text-sm font-bold text-gray-900">Report Conversation</h3>
        <p className="text-xs text-gray-500">
          Help us keep the BLX Orbit marketplace safe by reporting suspicious behavior.
        </p>
        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="text-[11px] font-semibold text-gray-700 block mb-1">Reason</label>
            <select
              value={reportReason}
              onChange={(e) => setReportReason(e.target.value)}
              className="w-full text-xs border border-gray-300 rounded-lg p-2 focus:border-[#002f34]"
            >
              <option value="SPAM_OR_FRAUD">Spam or Payment Fraud</option>
              <option value="INAPPROPRIATE_CONTENT">Harassment or Abusive Language</option>
              <option value="PROHIBITED_ITEM">Prohibited or Illegal Item</option>
              <option value="MISLEADING_PRICE">Fake Listing / Misleading Price</option>
              <option value="OTHER">Other Issue</option>
            </select>
          </div>
          <div>
            <label className="text-[11px] font-semibold text-gray-700 block mb-1">Details (Optional)</label>
            <textarea
              value={reportDetails}
              onChange={(e) => setReportDetails(e.target.value)}
              placeholder="Provide context for moderation team..."
              rows={3}
              className="w-full text-xs border border-gray-300 rounded-lg p-2 focus:border-[#002f34]"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 text-xs text-gray-600 hover:bg-gray-100 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-3 py-1.5 text-xs bg-rose-600 text-white font-bold rounded-lg hover:bg-rose-700 cursor-pointer"
            >
              Submit Report
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
